import { Contract, ContractRunner, Interface, Signature, Signer, ZeroAddress, isAddress } from "ethers";
import { HolderShareUpdate } from "./types";

export const ADMIN_SPLITTER_ABI = [
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function activeShareholders() view returns (uint256)",
  "function upstreamSplitter() view returns (address)",
  "function shares(address shareholder) view returns (uint256)",
  "function totalShares() view returns (uint256)",
  "function totalReceived(address token) view returns (uint256)",
  "function totalWithdrawn(address token) view returns (uint256)",
  "function unallocated(address token) view returns (uint256)",
  "function totalAllotment(address shareholder, address token) view returns (uint256)",
  "function availableAllotment(address shareholder, address token) view returns (uint256)",
  "function withdrawn(address shareholder, address token) view returns (uint256)",
  "function supportedTokensAll() view returns (address[])",
  "function beneficiary(address user) view returns (address)",
  "function beneficiaryOf(address shareholder) view returns (address)",
  "function nonces(address owner) view returns (uint256)",
  "function setShares(address shareholder, uint256 newShares)",
  "function setSharesMulti((address shareholder, uint256 shares)[] hs)",
  "function setSharesMultiMeta((address shareholder, uint256 shares)[] hsm, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function setSharesMultiMetaBytes((address shareholder, uint256 shares)[] hsm, uint256 deadline, bytes signature)",
  "function setBeneficiary(address beneficiary_)",
  "function setBeneficiaryMeta(address user, address beneficiary_, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function setBeneficiaryMetaBytes(address user, address beneficiary_, uint256 deadline, bytes signature)",
  "function saveRPSForToken(address token)",
  "function releaseUnallocated()",
  "function releaseUnallocated(address token)",
  "function releaseUnallocatedToPool(address token, uint256 amount)",
  "function sweepUnallocated(address token, address recipient, uint256 amount)",
  "function transferOwnership(address newOwner)",
  "function acceptOwnership()",
  "function withdraw(address shareholder, address tokenAddress, uint256 amount)",
  "function withdrawAll(address shareholder, address tokenAddress) returns (uint256)",
];

export const DATA_UNION_FACTORY_ABI = [
  "function allUnions(uint256 idx) view returns (address)",
  "function getUnionCount() view returns (uint256)",
  "function isDataUnion(address addr) view returns (bool)",
  "function unionInfo(address addr) view returns (address splitter, address sharesToken, address upstreamSplitter, address creator, uint8 kind, string name, uint256 createdAt)",
  "function createAdminDataUnion(string salt, string name, address admin, address[] tokens, address upstreamSplitter, uint256 configOptions) returns (address)",
  "function createERC20DataUnion(string salt, string tokenName, string tokenSymbol, uint256 initialSupply, address recipient, address minter, address[] tokens, address upstreamSplitter, uint256 configOptions) returns (address, address)",
  "function createVotesDataUnion(string salt, string tokenName, string tokenSymbol, uint256 initialSupply, address recipient, address minter, address[] tokens, address upstreamSplitter, uint256 configOptions) returns (address, address)",
];

export const MARKET_ABI = [
  "function nextOfferId() view returns (uint256)",
  "function getOffer(uint256 offerId) view returns ((uint256 id, bytes32 deploymentId, bytes32 dataId, address paymentToken, uint256 pricePerSecond, uint256 minDuration, uint256 maxDuration, address beneficiary, uint256 requiredFlags, uint256 readRoles, bool active))",
  "function getCost(uint256 offerId, uint256 duration) view returns (uint256 cost, address paymentToken, uint256 expires)",
  "function addOffer(bytes32 deploymentId, bytes32 dataId, address paymentToken, uint256 pricePerSecond, uint256 minDuration, uint256 maxDuration, address beneficiary, uint256 requiredFlags, uint256 readRoles) returns (uint256)",
  "function purchase(uint256[] offerIds, bytes32 recipientDeploymentId, uint256 duration) payable",
];

export const ACCESS_PERMISSIONS_ABI = [
  "function optInMerkleRoots(bytes32 deploymentId) view returns (bytes32)",
  "function setOptInMerkleRoot(bytes32 deploymentId, bytes32 merkleRoot)",
  "function getPermissions(bytes32 grantorDeploymentId, bytes32 granteeDeploymentId, bytes32 dataId) view returns ((uint256 requiredFlags, uint256 readRoles, uint256 expires))",
  "function canRead(address grantee, bytes32 grantorDeploymentId, bytes32 uid, bytes32 dataId, uint256 merkleFlags, bytes32[] merkleProof) view returns (bool)",
  "event AccessSet(bytes32 indexed grantorDeploymentId, bytes32 indexed granteeDeploymentId, bytes32 indexed dataId, uint256 requiredFlags, uint256 readRoles, uint256 expires)",
];

export const CLIENT_CONFIG_ABI = [
  "function ROLE_ADMIN() view returns (uint256)",
  "function ROLE_GRANT() view returns (uint256)",
  "function ROLE_READ() view returns (uint256)",
  "function ROLE_WRITE() view returns (uint256)",
  "function registerDeployment(bytes32 deploymentId, address adminKey, uint256 expires)",
  "function setKey(bytes32 deploymentId, address key, uint256 roles, uint256 expires)",
  "function setKeyMeta(bytes32 deploymentId, address signer, address key, uint256 roles, uint256 expires, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function getDeploymentId(address key) view returns (bytes32)",
  "function nonces(address owner) view returns (uint256)",
  "function hasRole(bytes32 deploymentId, address key, uint256 role) view returns (bool)",
];

export interface SignedMetaPayload {
  deadline: bigint;
  v: number;
  r: string;
  s: string;
}

/**
 * Signs an EIP-712 `SetSharesMulti` payload for AdminControlledSplitter.setSharesMultiMeta().
 */
export async function signSetSharesMultiMeta(
  signer: Pick<Signer, "signTypedData">,
  params: {
    splitterAddress: string;
    chainId: bigint;
    updates: HolderShareUpdate[];
    nonce: bigint;
    deadline: bigint;
    domainName?: string;
    domainVersion?: string;
  }
): Promise<SignedMetaPayload> {
  if (!isAddress(params.splitterAddress)) {
    throw new Error(`Invalid EVM splitterAddress: ${params.splitterAddress}`);
  }
  for (const u of params.updates) {
    if (!isAddress(u.shareholder)) {
      throw new Error(`Invalid EVM shareholder address: ${u.shareholder}`);
    }
  }
  const domainName = params.domainName ?? "FTDPDataUnion";
  const domainVersion = params.domainVersion ?? "1";
  if (!domainName.trim() || !domainVersion.trim()) {
    throw new Error("EIP-712 domainName and domainVersion must be non-empty when specified");
  }
  const sigHex = await signer.signTypedData(
    {
      name: domainName,
      version: domainVersion,
      chainId: params.chainId,
      verifyingContract: params.splitterAddress,
    },
    {
      HolderAndShares: [
        { name: "shareholder", type: "address" },
        { name: "shares", type: "uint256" },
      ],
      SetSharesMulti: [
        { name: "updates", type: "HolderAndShares[]" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    {
      updates: params.updates,
      nonce: params.nonce,
      deadline: params.deadline,
    }
  );
  const { v, r, s } = Signature.from(sigHex);
  return { deadline: params.deadline, v, r, s };
}

/**
 * Signs an EIP-712 `SetBeneficiary` payload for gasless payout routing.
 */
export async function signSetBeneficiaryMeta(
  signer: Pick<Signer, "signTypedData">,
  params: {
    splitterAddress: string;
    chainId: bigint;
    user: string;
    beneficiary: string;
    nonce: bigint;
    deadline: bigint;
    domainName?: string;
    domainVersion?: string;
  }
): Promise<SignedMetaPayload> {
  if (!isAddress(params.splitterAddress)) {
    throw new Error(`Invalid EVM splitterAddress: ${params.splitterAddress}`);
  }
  if (!isAddress(params.user)) {
    throw new Error(`Invalid EVM user address: ${params.user}`);
  }
  if (!isAddress(params.beneficiary)) {
    throw new Error(`Invalid EVM beneficiary address: ${params.beneficiary}`);
  }
  const domainName = params.domainName ?? "FTDPDataUnion";
  const domainVersion = params.domainVersion ?? "1";
  if (!domainName.trim() || !domainVersion.trim()) {
    throw new Error("EIP-712 domainName and domainVersion must be non-empty when specified");
  }
  const sigHex = await signer.signTypedData(
    {
      name: domainName,
      version: domainVersion,
      chainId: params.chainId,
      verifyingContract: params.splitterAddress,
    },
    {
      SetBeneficiary: [
        { name: "user", type: "address" },
        { name: "beneficiary", type: "address" },
        { name: "deadline", type: "uint256" },
        { name: "nonce", type: "uint256" },
      ],
    },
    {
      user: params.user,
      beneficiary: params.beneficiary,
      deadline: params.deadline,
      nonce: params.nonce,
    }
  );
  const { v, r, s } = Signature.from(sigHex);
  return { deadline: params.deadline, v, r, s };
}

export class DataUnionClient {
  public readonly factory?: Contract;
  public readonly market?: Contract;
  public readonly accessPermissions?: Contract;
  public readonly clientConfig?: Contract;

  constructor(
    public readonly runner: ContractRunner,
    addresses: {
      factory?: string;
      market?: string;
      accessPermissions?: string;
      clientConfig?: string;
    }
  ) {
    if (addresses.factory) this.factory = new Contract(addresses.factory, DATA_UNION_FACTORY_ABI, runner);
    if (addresses.market) this.market = new Contract(addresses.market, MARKET_ABI, runner);
    if (addresses.accessPermissions) {
      this.accessPermissions = new Contract(addresses.accessPermissions, ACCESS_PERMISSIONS_ABI, runner);
    }
    if (addresses.clientConfig) {
      this.clientConfig = new Contract(addresses.clientConfig, CLIENT_CONFIG_ABI, runner);
    }
  }

  splitter(splitterAddress: string): Contract {
    return new Contract(splitterAddress, ADMIN_SPLITTER_ABI, this.runner);
  }
}

const ADMIN_SPLITTER_IFACE = new Interface(ADMIN_SPLITTER_ABI);

export const SPLITTER_SELECTORS = {
  availableAllotment: ADMIN_SPLITTER_IFACE.getFunction("availableAllotment")!.selector,
  withdrawAll: ADMIN_SPLITTER_IFACE.getFunction("withdrawAll")!.selector,
  totalShares: ADMIN_SPLITTER_IFACE.getFunction("totalShares")!.selector,
  shares: ADMIN_SPLITTER_IFACE.getFunction("shares")!.selector,
  nonces: ADMIN_SPLITTER_IFACE.getFunction("nonces")!.selector,
  owner: ADMIN_SPLITTER_IFACE.getFunction("owner")!.selector,
  releaseUnallocated: ADMIN_SPLITTER_IFACE.getFunction("releaseUnallocated()")!.selector,
  releaseUnallocatedToken: ADMIN_SPLITTER_IFACE.getFunction("releaseUnallocated(address)")!.selector,
} as const;

export function encodeAvailableAllotmentCall(shareholder: string, tokenAddress: string = ZeroAddress): string {
  if (!isAddress(shareholder)) throw new Error(`Invalid EVM shareholder address: ${shareholder}`);
  if (!isAddress(tokenAddress)) throw new Error(`Invalid EVM token address: ${tokenAddress}`);
  return ADMIN_SPLITTER_IFACE.encodeFunctionData("availableAllotment", [shareholder, tokenAddress]);
}

export function encodeWithdrawAllCall(shareholder: string, tokenAddress: string = ZeroAddress): string {
  if (!isAddress(shareholder)) throw new Error(`Invalid EVM shareholder address: ${shareholder}`);
  if (!isAddress(tokenAddress)) throw new Error(`Invalid EVM token address: ${tokenAddress}`);
  return ADMIN_SPLITTER_IFACE.encodeFunctionData("withdrawAll", [shareholder, tokenAddress]);
}

export function encodeNoncesCall(ownerAddress: string): string {
  if (!isAddress(ownerAddress)) throw new Error(`Invalid EVM owner address: ${ownerAddress}`);
  return ADMIN_SPLITTER_IFACE.encodeFunctionData("nonces", [ownerAddress]);
}
