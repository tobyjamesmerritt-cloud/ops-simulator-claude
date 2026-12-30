/// <reference lib="webworker" />
/**
 * Web Worker entry: runs one chunk of replications off the UI thread (PRD §3: "Run the
 * engine in a Web Worker so the UI stays responsive"). Receives a ChunkRequest, replies
 * with a ChunkResponse. It first says that it has loaded, so the caller can tell a file that
 * never loaded from a run that broke. Errors are replied, never thrown, so the caller always hears back.
 */
import { runChunk, type ChunkRequest, type WorkerMessage } from './run-workflow'

self.onmessage = (event: MessageEvent<ChunkRequest>) => {
  self.postMessage(runChunk(event.data) satisfies WorkerMessage)
}

self.postMessage({ loaded: true } satisfies WorkerMessage)
