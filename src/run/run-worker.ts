/// <reference lib="webworker" />
/**
 * Web Worker entry: runs one chunk of replications off the UI thread (PRD §3: "Run the
 * engine in a Web Worker so the UI stays responsive"). Receives a ChunkRequest, replies
 * with a ChunkResponse. Errors are replied, never thrown, so the caller always hears back.
 */
import { runChunk, type ChunkRequest } from './run-workflow'

self.onmessage = (event: MessageEvent<ChunkRequest>) => {
  self.postMessage(runChunk(event.data))
}
