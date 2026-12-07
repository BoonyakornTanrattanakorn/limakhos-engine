import type {
  AnalysisLine,
  AnalysisProgress,
  AnalysisResult,
  GameOutcome,
  MoveDto,
  MoveScoresResult,
  PositionSnapshot,
  WasmRequest,
  WasmResponse,
} from "./types";

interface PendingCall {
  resolve: (resp: WasmResponse) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: AnalysisProgress) => void;
}

interface WorkerSlot {
  worker: Worker;
  pending: Map<number, PendingCall>;
  abortView: Int32Array | null;
  softAborting: boolean;
  drainResolvers: Array<() => void>;
}

interface WorkerOutbound {
  id: number;
  resp?: WasmResponse;
  progress?: AnalysisProgress;
}

export class AnalysisCancelledError extends Error {
  constructor() {
    super("Analysis cancelled");
    this.name = "AnalysisCancelledError";
  }
}

export interface AnalysisProgressUpdate {
  depth: number;
  nodes: number;
  lines: AnalysisLine[];
}

export interface AnalyzeOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxTimeMs?: number;
  threads?: number;
  multipv?: number;
  historyHashes?: string[];
  legalMoves?: string[];
  resume?: boolean;
  onProgress?: (update: AnalysisProgressUpdate) => void;
}

export interface ScoreMovesOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxTimeMs?: number;
  historyHashes?: string[];
  /** Optional subset of legal moves (long notation) to score. */
  moves?: string[];
  /** Review worker lane; each lane owns an independent worker (and transposition table). */
  lane?: number;
}

export type EngineLoadState = "idle" | "loading" | "ready" | "error";

export type EngineLoadListener = (state: EngineLoadState, error: Error | null) => void;

/**
 * Off-main-thread client for the local Rust WASM rules & analysis engine.
 *
 * Defers downloading/compiling the WASM module and spawning Web Workers until
 * first actual engine need (via a single shared loading promise), then keeps a
 * dedicated interactive rules worker plus a preemptible analysis worker pool.
 */
export class MakhosEngineClient {
  private rulesSlot: WorkerSlot | null = null;
  private analysisSlots: WorkerSlot[] = [];
  private reviewSlots: WorkerSlot[] = [];
  private reviewRunId = 0;
  private nextId = 1;
  private activeAnalysisRunId = 0;
  private compiledModule: WebAssembly.Module | null = null;
  private loadPromise: Promise<WebAssembly.Module> | null = null;
  private loadState: EngineLoadState = "idle";
  private loadError: Error | null = null;
  private loadGeneration = 0;
  private stateListeners = new Set<EngineLoadListener>();

  getLoadState(): { state: EngineLoadState; error: Error | null } {
    return { state: this.loadState, error: this.loadError };
  }

  onLoadStateChange(listener: EngineLoadListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private notifyLoadState(): void {
    for (const listener of this.stateListeners) {
      listener(this.loadState, this.loadError);
    }
  }

  /**
   * Lazily fetch and compile the WASM module using a single shared promise so
   * concurrent callers share one download/compile. Clears the promise on failure
   * so a subsequent call or user retry can re-attempt loading.
   */
  ensureLoaded(): Promise<WebAssembly.Module> {
    if (this.compiledModule) {
      return Promise.resolve(this.compiledModule);
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }
    if (typeof fetch !== "function" || typeof WebAssembly === "undefined") {
      const err = new Error("WebAssembly or fetch is unavailable in this environment");
      this.loadState = "error";
      this.loadError = err;
      this.notifyLoadState();
      return Promise.reject(err);
    }

    const gen = this.loadGeneration;
    this.loadState = "loading";
    this.loadError = null;
    this.notifyLoadState();

    this.loadPromise = (async () => {
      try {
        const url = `${import.meta.env.BASE_URL}wasm/makhos_wasm.wasm`;
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(`Failed to fetch WASM engine (${res.status} ${res.statusText || "error"})`);
        }
        let mod: WebAssembly.Module;
        const contentType = res.headers?.get("content-type") ?? "";
        if (
          typeof WebAssembly.compileStreaming === "function" &&
          contentType.includes("application/wasm")
        ) {
          mod = await WebAssembly.compileStreaming(res);
        } else {
          const bytes = await res.arrayBuffer();
          mod = await WebAssembly.compile(bytes);
        }
        if (gen !== this.loadGeneration) {
          throw new Error("Engine client destroyed");
        }
        this.compiledModule = mod;
        this.loadState = "ready";
        this.loadError = null;
        this.notifyLoadState();
        return mod;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (gen === this.loadGeneration) {
          this.loadPromise = null;
          this.loadState = "error";
          this.loadError = error;
          this.notifyLoadState();
        }
        throw error;
      }
    })();

    return this.loadPromise;
  }

  preload(): Promise<WebAssembly.Module> {
    return this.ensureLoaded();
  }

  private canUseSharedAbort(): boolean {
    return (
      typeof SharedArrayBuffer !== "undefined" &&
      typeof Atomics !== "undefined" &&
      typeof globalThis !== "undefined" &&
      (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true
    );
  }

  private flushDrain(slot: WorkerSlot): void {
    if (slot.pending.size > 0) return;
    slot.softAborting = false;
    if (slot.drainResolvers.length > 0) {
      const resolvers = slot.drainResolvers.splice(0);
      for (const resolve of resolvers) resolve();
    }
  }

  private createSlot(withAbortBuffer = false): WorkerSlot {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const pending = new Map<number, PendingCall>();
    let abortBuffer: SharedArrayBuffer | undefined;
    let abortView: Int32Array | null = null;
    if (withAbortBuffer && this.canUseSharedAbort()) {
      abortBuffer = new SharedArrayBuffer(4);
      abortView = new Int32Array(abortBuffer);
    }
    const slot: WorkerSlot = {
      worker,
      pending,
      abortView,
      softAborting: false,
      drainResolvers: [],
    };

    if (this.compiledModule || abortBuffer) {
      try {
        worker.postMessage({
          type: "init",
          module: this.compiledModule ?? undefined,
          abortBuffer,
        });
      } catch {
        // Fallback to worker fetch
      }
    }

    worker.onmessage = (ev: MessageEvent<WorkerOutbound>) => {
      const { id, resp, progress } = ev.data;
      const entry = pending.get(id);
      if (!entry) return;
      if (progress) {
        entry.onProgress?.(progress);
        return;
      }
      if (!resp) return;
      pending.delete(id);
      this.flushDrain(slot);
      if (resp.ok === "error") {
        entry.reject(new Error(resp.message));
      } else {
        entry.resolve(resp);
      }
    };

    worker.onerror = (ev) => {
      const err = new Error(ev.message || "WASM worker crashed");
      for (const [, p] of pending) {
        p.reject(err);
      }
      pending.clear();
      this.flushDrain(slot);
      if (this.rulesSlot === slot) {
        this.rulesSlot = null;
      } else {
        const idx = this.analysisSlots.indexOf(slot);
        if (idx !== -1) this.analysisSlots.splice(idx, 1);
        const reviewIdx = this.reviewSlots.indexOf(slot);
        if (reviewIdx !== -1) this.reviewSlots.splice(reviewIdx, 1);
      }
    };

    return slot;
  }

  private async getRulesSlot(): Promise<WorkerSlot> {
    await this.ensureLoaded();
    if (!this.rulesSlot) {
      this.rulesSlot = this.createSlot(false);
    }
    return this.rulesSlot;
  }

  private async getAnalysisSlots(count: number): Promise<WorkerSlot[]> {
    await this.ensureLoaded();
    while (this.analysisSlots.length < count) {
      this.analysisSlots.push(this.createSlot(true));
    }
    return this.analysisSlots.slice(0, count);
  }

  private async waitForSlotIdle(slot: WorkerSlot): Promise<WorkerSlot> {
    if (slot.pending.size === 0) return slot;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 150);
      slot.drainResolvers.push(finish);
    });
    if (slot.pending.size === 0) return slot;

    // Fallback: worker did not drain in time, replace it.
    slot.worker.terminate();
    const err = new AnalysisCancelledError();
    for (const [, p] of slot.pending) {
      p.reject(err);
    }
    slot.pending.clear();
    this.flushDrain(slot);
    const fresh = this.createSlot(true);
    const idx = this.analysisSlots.indexOf(slot);
    if (idx !== -1) {
      this.analysisSlots[idx] = fresh;
    }
    return fresh;
  }

  private callOnSlot(
    slot: WorkerSlot,
    req: WasmRequest,
    onProgress?: (progress: AnalysisProgress) => void,
  ): Promise<WasmResponse> {
    const id = this.nextId++;
    if (slot.abortView) {
      Atomics.store(slot.abortView, 0, 0);
    }
    return new Promise((resolve, reject) => {
      slot.pending.set(id, { resolve, reject, onProgress });
      slot.worker.postMessage({ id, req });
    });
  }

  /**
   * Cooperatively abort any running analysis workers so they exit cleanly
   * while preserving their transposition tables and `last_search` state.
   * Falls back to terminating busy workers when SharedArrayBuffer is unavailable.
   * Returns true if all running workers were stopped without termination.
   */
  stopAnalysisSoft(): boolean {
    this.activeAnalysisRunId += 1;
    let preservedAll = true;
    const survivors: WorkerSlot[] = [];
    for (const slot of this.analysisSlots) {
      if (slot.pending.size > 0) {
        if (slot.abortView) {
          slot.softAborting = true;
          Atomics.store(slot.abortView, 0, 1);
          survivors.push(slot);
        } else {
          preservedAll = false;
          slot.worker.terminate();
          const err = new AnalysisCancelledError();
          for (const [, p] of slot.pending) {
            p.reject(err);
          }
          slot.pending.clear();
          this.flushDrain(slot);
        }
      } else {
        survivors.push(slot);
      }
    }
    this.analysisSlots = survivors;
    return preservedAll;
  }

  /**
   * Immediately preempt any in-flight analysis workers without touching the
   * interactive rules worker or idle analysis workers.
   */
  cancelAnalysis(): void {
    this.stopAnalysisSoft();
  }

  async inspect(fen?: string, historyHashes?: string[]): Promise<PositionSnapshot> {
    const slot = await this.getRulesSlot();
    const resp = await this.callOnSlot(slot, {
      cmd: "inspect",
      fen,
      history_hashes: historyHashes,
    });
    if (resp.ok !== "snapshot") throw new Error(`Unexpected response: ${resp.ok}`);
    return resp;
  }

  async applyMove(
    fen: string,
    move: string,
    historyHashes?: string[],
  ): Promise<{ notation: string; applied: MoveDto; snapshot: PositionSnapshot }> {
    const slot = await this.getRulesSlot();
    const resp = await this.callOnSlot(slot, {
      cmd: "apply_move",
      fen,
      move,
      history_hashes: historyHashes,
    });
    if (resp.ok !== "move_applied") throw new Error(`Unexpected response: ${resp.ok}`);
    return { notation: resp.notation, applied: resp.applied, snapshot: resp.snapshot };
  }

  async analyze(fen: string, opts: AnalyzeOptions = {}): Promise<AnalysisResult> {
    this.cancelAnalysis();
    const runId = this.activeAnalysisRunId;
    await this.ensureLoaded();
    if (runId !== this.activeAnalysisRunId) {
      throw new AnalysisCancelledError();
    }

    const maxDepth = Math.max(1, Math.min(48, Math.round(opts.maxDepth ?? 8)));
    const maxTimeMs =
      opts.maxTimeMs !== undefined && opts.maxTimeMs > 0 ? Math.round(opts.maxTimeMs) : undefined;
    const maxNodes = opts.maxNodes;
    const multipv = Math.max(1, opts.multipv ?? 3);
    const threads = Math.max(1, Math.min(16, Math.round(opts.threads ?? 1)));

    let moveNotations = opts.legalMoves;
    if (threads > 1 && !moveNotations) {
      const snap = await this.inspect(fen, opts.historyHashes);
      if (runId !== this.activeAnalysisRunId) {
        throw new AnalysisCancelledError();
      }
      moveNotations = snap.legal_moves.map((m) => m.long_notation);
    }

    if (threads <= 1 || !moveNotations || moveNotations.length <= 1) {
      const [rawSlot] = await this.getAnalysisSlots(1);
      const slot = await this.waitForSlotIdle(rawSlot);
      if (runId !== this.activeAnalysisRunId) {
        throw new AnalysisCancelledError();
      }
      let latestLines: AnalysisLine[] = [];
      let lastEmit = 0;

      const resp = await this.callOnSlot(
        slot,
        {
          cmd: "analyze",
          fen,
          max_depth: maxDepth,
          max_nodes: maxNodes,
          max_time_ms: maxTimeMs,
          multipv,
          history_hashes: opts.historyHashes,
          resume: opts.resume ?? false,
        },
        (p) => {
          if (runId !== this.activeAnalysisRunId) return;
          const hasLines = p.lines !== undefined;
          if (hasLines) {
            latestLines = p.lines!;
          }
          const now = performance.now();
          if (!hasLines && now - lastEmit < 50) return;
          lastEmit = now;
          opts.onProgress?.({
            depth: p.depth,
            nodes: p.nodes,
            lines: latestLines,
          });
        },
      );
      if (runId !== this.activeAnalysisRunId) {
        throw new AnalysisCancelledError();
      }
      if (resp.ok !== "analysis") throw new Error(`Unexpected response: ${resp.ok}`);
      return resp;
    }

    const workerCount = Math.min(threads, moveNotations.length);
    const buckets: string[][] = Array.from({ length: workerCount }, () => []);
    moveNotations.forEach((mv, idx) => {
      buckets[idx % workerCount].push(mv);
    });

    const perWorkerNodes =
      maxNodes !== undefined && maxNodes > 0
        ? Math.max(1, Math.ceil(maxNodes / workerCount))
        : maxNodes;

    const rawSlots = await this.getAnalysisSlots(workerCount);
    const slots = await Promise.all(rawSlots.map((s) => this.waitForSlotIdle(s)));
    if (runId !== this.activeAnalysisRunId) {
      throw new AnalysisCancelledError();
    }
    const resume = opts.resume ?? false;
    const states = Array.from({ length: workerCount }, () => ({
      depth: 0,
      nodes: 0,
      lines: [] as AnalysisLine[],
      foundMate: false,
      initialized: !resume,
    }));

    let lastEmit = 0;
    const emitMerged = (force: boolean) => {
      if (runId !== this.activeAnalysisRunId || !opts.onProgress) return;
      if (states.some((s) => !s.initialized)) return;
      const now = performance.now();
      if (!force && now - lastEmit < 55) return;
      lastEmit = now;

      let totalNodes = 0;
      const nonMateDepths: number[] = [];
      let maxDepthSeen = 0;
      const allLines: AnalysisLine[] = [];

      for (const st of states) {
        totalNodes += st.nodes;
        if (st.depth > maxDepthSeen) maxDepthSeen = st.depth;
        if (!st.foundMate) {
          nonMateDepths.push(st.depth);
        }
        allLines.push(...st.lines);
      }

      const depth =
        nonMateDepths.length > 0 ? Math.min(...nonMateDepths) : maxDepthSeen;

      allLines.sort((a, b) => b.score_cp - a.score_cp);
      const mergedLines = allLines.slice(0, multipv).map((line, i) => ({
        ...line,
        multipv: i + 1,
      }));

      opts.onProgress({
        depth,
        nodes: totalNodes,
        lines: mergedLines,
      });
    };

    const results = await Promise.all(
      buckets.map(async (rootMoves, idx) => {
        const resp = await this.callOnSlot(
          slots[idx],
          {
            cmd: "analyze",
            fen,
            max_depth: maxDepth,
            max_nodes: perWorkerNodes,
            max_time_ms: maxTimeMs,
            multipv: Math.min(multipv, rootMoves.length),
            history_hashes: opts.historyHashes,
            root_moves: rootMoves,
            resume,
          },
          (p) => {
            if (runId !== this.activeAnalysisRunId) return;
            states[idx].depth = p.depth;
            states[idx].nodes = p.nodes;
            if (p.lines !== undefined) {
              states[idx].lines = p.lines;
              states[idx].foundMate =
                p.lines.length > 0 && p.lines[0].mate_in !== null;
              states[idx].initialized = true;
            }
            emitMerged(false);
          },
        );
        if (resp.ok !== "analysis") throw new Error(`Unexpected response: ${resp.ok}`);
        states[idx].depth = resp.depth;
        states[idx].nodes = resp.nodes;
        states[idx].lines = resp.lines;
        states[idx].foundMate =
          resp.lines.length > 0 && resp.lines[0].mate_in !== null;
        states[idx].initialized = true;
        emitMerged(true);
        return resp;
      }),
    );

    if (runId !== this.activeAnalysisRunId) {
      throw new AnalysisCancelledError();
    }

    let totalNodes = 0;
    const nonMateDepths: number[] = [];
    let maxDepthSeen = 0;
    const allLines: AnalysisLine[] = [];
    for (const r of results) {
      totalNodes += r.nodes;
      if (r.depth > maxDepthSeen) maxDepthSeen = r.depth;
      const isMate = r.lines.length > 0 && r.lines[0].mate_in !== null;
      if (r.depth > 0 && !isMate) {
        nonMateDepths.push(r.depth);
      }
      allLines.push(...r.lines);
    }

    allLines.sort((a, b) => b.score_cp - a.score_cp);
    const mergedLines = allLines.slice(0, multipv).map((line, i) => ({
      ...line,
      multipv: i + 1,
    }));

    return {
      depth: nonMateDepths.length > 0 ? Math.min(...nonMateDepths) : maxDepthSeen,
      nodes: totalNodes,
      lines: mergedLines,
    };
  }

  /**
   * Score every legal move of a position (best first) on a dedicated review worker lane that is
   * independent from the live analysis pool, so a running game review never fights the analysis board.
   */
  async scoreMoves(fen: string, opts: ScoreMovesOptions = {}): Promise<MoveScoresResult> {
    await this.ensureLoaded();
    const runId = this.reviewRunId;
    const lane = Math.max(0, Math.min(15, Math.round(opts.lane ?? 0)));
    while (this.reviewSlots.length <= lane) {
      this.reviewSlots.push(this.createSlot(false));
    }
    const slot = this.reviewSlots[lane];
    const resp = await this.callOnSlot(slot, {
      cmd: "score_moves",
      fen,
      max_depth: Math.max(1, Math.min(48, Math.round(opts.maxDepth ?? 8))),
      max_nodes: opts.maxNodes,
      max_time_ms: opts.maxTimeMs !== undefined && opts.maxTimeMs > 0 ? Math.round(opts.maxTimeMs) : undefined,
      history_hashes: opts.historyHashes,
      moves: opts.moves,
    });
    if (runId !== this.reviewRunId) throw new AnalysisCancelledError();
    if (resp.ok !== "move_scores") throw new Error(`Unexpected response: ${resp.ok}`);
    return resp;
  }

  /** Abort any in-flight game review by tearing down its worker lanes. */
  cancelReview(): void {
    this.reviewRunId += 1;
    const err = new AnalysisCancelledError();
    for (const slot of this.reviewSlots) {
      slot.worker.terminate();
      for (const [, p] of slot.pending) {
        p.reject(err);
      }
      slot.pending.clear();
    }
    this.reviewSlots = [];
  }

  async aiMove(
    fen: string,
    level: number,
    historyHashes?: string[],
  ): Promise<{ chosen: MoveDto | null; analysis: AnalysisResult }> {
    const slot = await this.getRulesSlot();
    const seed = Math.floor(Math.random() * 1_000_000_000);
    const resp = await this.callOnSlot(slot, {
      cmd: "ai_move",
      fen,
      level,
      seed,
      history_hashes: historyHashes,
    });
    if (resp.ok !== "ai_move") throw new Error(`Unexpected response: ${resp.ok}`);
    return { chosen: resp.chosen, analysis: resp.analysis };
  }

  async exportPdn(params: {
    initialFen?: string;
    moves: string[];
    event?: string;
    lightPlayer?: string;
    darkPlayer?: string;
  }): Promise<string> {
    const slot = await this.getRulesSlot();
    const resp = await this.callOnSlot(slot, {
      cmd: "export_pdn",
      initial_fen: params.initialFen,
      moves: params.moves,
      event: params.event,
      light_player: params.lightPlayer,
      dark_player: params.darkPlayer,
    });
    if (resp.ok !== "pdn") throw new Error(`Unexpected response: ${resp.ok}`);
    return resp.pdn;
  }

  async importPdn(pdn: string): Promise<{
    initialFen: string;
    notations: string[];
    fens: string[];
    hashes: string[];
    outcome: GameOutcome;
  }> {
    const slot = await this.getRulesSlot();
    const resp = await this.callOnSlot(slot, { cmd: "import_pdn", pdn });
    if (resp.ok !== "imported_pdn") throw new Error(`Unexpected response: ${resp.ok}`);
    return {
      initialFen: resp.initial_fen,
      notations: resp.notations,
      fens: resp.fens,
      hashes: resp.hashes,
      outcome: resp.outcome,
    };
  }

  async clearCache(): Promise<void> {
    this.cancelAnalysis();
    if (!this.rulesSlot && this.analysisSlots.length === 0) {
      return;
    }
    const analysisTargets = await Promise.all(
      this.analysisSlots.map((slot) => this.waitForSlotIdle(slot)),
    );
    const targets: WorkerSlot[] = [...analysisTargets];
    if (this.rulesSlot) targets.push(this.rulesSlot);
    await Promise.all(
      targets.map((slot) => this.callOnSlot(slot, { cmd: "clear_cache" }).catch(() => {})),
    );
  }

  destroy(): void {
    this.loadGeneration += 1;
    this.cancelAnalysis();
    this.cancelReview();
    if (this.rulesSlot) {
      this.rulesSlot.worker.terminate();
      this.rulesSlot.pending.clear();
      this.rulesSlot = null;
    }
    for (const slot of this.analysisSlots) {
      slot.worker.terminate();
      slot.pending.clear();
    }
    this.analysisSlots = [];
    this.compiledModule = null;
    this.loadPromise = null;
    this.loadState = "idle";
    this.loadError = null;
    this.stateListeners.clear();
  }
}
