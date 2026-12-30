import { parentPort } from "node:worker_threads";
import { ConsentMerkleTree } from "@ftdp/sdk";

interface BuildRequest {
  jobId: number;
  deploymentId: string;
  entries: Array<[string, string]>;
}

if (parentPort) {
  parentPort.on("message", (req: BuildRequest) => {
    try {
      const parsed = req.entries.map(([uidHash, flags]) => ({
        uidHash,
        flags: BigInt(flags),
      }));
      const tree = new ConsentMerkleTree(parsed);
      parentPort!.postMessage({
        ok: true,
        jobId: req.jobId,
        deploymentId: req.deploymentId,
        entries: tree.entries.map((e) => [e.uidHash, e.flags.toString()] as [string, string]),
        leaves: tree.leaves,
        layers: tree.layers,
        root: tree.root,
      });
    } catch (err) {
      parentPort!.postMessage({
        ok: false,
        jobId: req.jobId,
        deploymentId: req.deploymentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
