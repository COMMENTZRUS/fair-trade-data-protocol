import { ethers } from "ethers";
import { ACCESS_PERMISSIONS_ABI, CLIENT_CONFIG_ABI } from "@ftdp/sdk";

export interface PermissionGrantView {
  requiredFlags: bigint;
  readRoles: bigint;
  expires: bigint;
}

export interface ChainBridge {
  hasWriteRole(deploymentId: string, signer: string): Promise<boolean>;
  getDeploymentIdForKey(keyAddress: string): Promise<string>;
  getPermissions(
    grantorDeploymentId: string,
    granteeDeploymentId: string,
    dataId: string
  ): Promise<PermissionGrantView>;
  canRead(params: {
    grantee: string;
    grantorDeploymentId: string;
    uidHash: string;
    dataId: string;
    merkleFlags: bigint;
    merkleProof: string[];
  }): Promise<boolean>;
  commitOptInMerkleRoot(deploymentId: string, merkleRoot: string): Promise<{ txHash: string }>;
  destroy?(): void;
}

export class EthersChainBridge implements ChainBridge {
  private readonly provider: ethers.JsonRpcProvider;
  private readonly clientConfig: ethers.Contract;
  private readonly accessPermissions: ethers.Contract;
  private readonly accessPermissionsWriter?: ethers.Contract;

  constructor(params: {
    rpcUrl: string;
    clientConfigAddress: string;
    accessPermissionsAddress: string;
    operatorPrivateKey?: string;
  }) {
    this.provider = new ethers.JsonRpcProvider(params.rpcUrl);
    this.clientConfig = new ethers.Contract(params.clientConfigAddress, CLIENT_CONFIG_ABI, this.provider);
    this.accessPermissions = new ethers.Contract(params.accessPermissionsAddress, ACCESS_PERMISSIONS_ABI, this.provider);
    if (params.operatorPrivateKey) {
      const signer = new ethers.Wallet(params.operatorPrivateKey, this.provider);
      this.accessPermissionsWriter = this.accessPermissions.connect(signer) as ethers.Contract;
    }
  }

  destroy(): void {
    this.provider.destroy();
  }

  async hasWriteRole(deploymentId: string, signer: string): Promise<boolean> {
    const roleWrite = await this.clientConfig.ROLE_WRITE();
    const roleAdmin = await this.clientConfig.ROLE_ADMIN();
    const [canWrite, isAdmin] = await Promise.all([
      this.clientConfig.hasRole(deploymentId, signer, roleWrite),
      this.clientConfig.hasRole(deploymentId, signer, roleAdmin),
    ]);
    return Boolean(canWrite || isAdmin);
  }

  async getDeploymentIdForKey(keyAddress: string): Promise<string> {
    return String(await this.clientConfig.getDeploymentId(keyAddress));
  }

  async getPermissions(
    grantorDeploymentId: string,
    granteeDeploymentId: string,
    dataId: string
  ): Promise<PermissionGrantView> {
    const raw = await this.accessPermissions.getPermissions(grantorDeploymentId, granteeDeploymentId, dataId);
    const res = raw && typeof raw === "object" && "requiredFlags" in raw ? raw : raw?.[0] ?? raw;
    return {
      requiredFlags: BigInt(res?.requiredFlags ?? res?.[0] ?? 0n),
      readRoles: BigInt(res?.readRoles ?? res?.[1] ?? 0n),
      expires: BigInt(res?.expires ?? res?.[2] ?? 0n),
    };
  }

  async canRead(params: {
    grantee: string;
    grantorDeploymentId: string;
    uidHash: string;
    dataId: string;
    merkleFlags: bigint;
    merkleProof: string[];
  }): Promise<boolean> {
    return Boolean(
      await this.accessPermissions.canRead(
        params.grantee,
        params.grantorDeploymentId,
        params.uidHash,
        params.dataId,
        params.merkleFlags,
        params.merkleProof
      )
    );
  }

  async commitOptInMerkleRoot(deploymentId: string, merkleRoot: string): Promise<{ txHash: string }> {
    if (!this.accessPermissionsWriter) {
      throw new Error("FTDP_OPERATOR_PRIVATE_KEY not configured on gateway for setOptInMerkleRoot");
    }
    const tx = await this.accessPermissionsWriter.setOptInMerkleRoot(deploymentId, merkleRoot);
    const receipt = await tx.wait();
    return { txHash: receipt?.hash || tx.hash };
  }
}
