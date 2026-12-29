const assert = require("assert");
const {
  CHAIN_ID,
  ethers,
  createTestEnv,
  hashConsentLeaf,
  buildMerkleTree,
  expectRevert,
} = require("./lib/vm-harness");

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("Bug 1 Regression: saveRPS accounts for tokens[1..n] when tokens[0] (ETH) has 0 receipts", async () => {
  const env = await createTestEnv();
  const [owner, admin, , u1, u2] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const ftd = await env.deploy(owner, "MockERC20", ["Fair Trade Data", "FTD", 18]);
  const tokens = [ethers.ZeroAddress, usdc.address, ftd.address];

  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("1000000", 6)]);
  await ftd.tx(owner, "mint", [owner.address, ethers.parseEther("1000000")]);

  await factory.tx(owner, "createAdminDataUnion", ["multi-token", "MultiToken Union", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  const union = env.bind(unionAddr, "FtdpAdminSplitter");

  await union.tx(admin, "setShares", [u1.address, 100n]);
  const usdcAmt = ethers.parseUnits("1000", 6);
  const ftdAmt = ethers.parseEther("500");
  await usdc.tx(owner, "transfer", [unionAddr, usdcAmt]);
  await ftd.tx(owner, "transfer", [unionAddr, ftdAmt]);

  // u2 joins with 100 shares -> saveRPS MUST account for USDC & FTD despite 0 ETH!
  await union.tx(admin, "setShares", [u2.address, 100n]);

  assert.strictEqual(await union.call("availableAllotment", u1.address, usdc.address), usdcAmt);
  assert.strictEqual(await union.call("availableAllotment", u1.address, ftd.address), ftdAmt);
  assert.strictEqual(await union.call("availableAllotment", u2.address, usdc.address), 0n);
  assert.strictEqual(await union.call("availableAllotment", u2.address, ftd.address), 0n);

  // Subsequent 1000 USDC splits 50/50
  await usdc.tx(owner, "transfer", [unionAddr, usdcAmt]);
  assert.strictEqual(await union.call("availableAllotment", u1.address, usdc.address), ethers.parseUnits("1500", 6));
  assert.strictEqual(await union.call("availableAllotment", u2.address, usdc.address), ethers.parseUnits("500", 6));
});

test("Bug 2 & 4 Regression: AutoPullSplitter wires upstream in init() and pulls on-demand during withdraw()", async () => {
  const env = await createTestEnv();
  const [owner, admin, , u1, u2] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const tokens = [ethers.ZeroAddress, usdc.address];

  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("100000", 6)]);

  await factory.tx(owner, "createAdminDataUnion", ["root", "Root Union", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const rootAddr = await factory.call("allUnions", 0);
  const root = env.bind(rootAddr, "FtdpAdminSplitter");

  await factory.tx(owner, "createAdminDataUnion", ["sub", "App Sub", admin.address, tokens, rootAddr, 0n]);
  const subAddr = await factory.call("allUnions", 1);
  const sub = env.bind(subAddr, "FtdpAdminSplitter");

  assert.strictEqual(await sub.call("upstreamSplitter"), rootAddr);

  await root.tx(admin, "setShares", [subAddr, 100n]);
  await sub.tx(admin, "setSharesMulti", [[
    { shareholder: u1.address, shares: 60n },
    { shareholder: u2.address, shares: 40n },
  ]]);

  await usdc.tx(owner, "transfer", [rootAddr, ethers.parseUnits("1000", 6)]);
  assert.strictEqual(await usdc.call("balanceOf", subAddr), 0n);

  // Withdraw directly from Tier-2 BEFORE any saveRPS/pullAllFromUpstream
  await sub.tx(u1, "withdrawAll", [u1.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", u1.address), ethers.parseUnits("600", 6));

  await sub.tx(u2, "withdrawAll", [u2.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", u2.address), ethers.parseUnits("400", 6));
});

test("Bug 3 Regression: setSharesMultiMeta succeeds when relayed by third party and blocks replay", async () => {
  const env = await createTestEnv();
  const [owner, admin, relayer, u1, u2] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  await factory.tx(owner, "createAdminDataUnion", ["meta", "Meta Union", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  const union = env.bind(unionAddr, "FtdpAdminSplitter");

  const deadline = env.getTimestamp() + 3600n;
  const nonce = await union.call("nonces", admin.address);
  const updates = [
    { shareholder: u1.address, shares: 750n },
    { shareholder: u2.address, shares: 250n },
  ];

  const sig = await admin.wallet.signTypedData(
    { name: "FTDPDataUnion", version: "1", chainId: CHAIN_ID, verifyingContract: unionAddr },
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
    { updates, nonce, deadline }
  );
  const { v, r, s } = ethers.Signature.from(sig);

  await union.tx(relayer, "setSharesMultiMeta", [updates, deadline, v, r, s]);
  assert.strictEqual(await union.call("shares", u1.address), 750n);
  assert.strictEqual(await union.call("shares", u2.address), 250n);
  assert.strictEqual(await union.call("totalShares"), 1000n);

  // Replay must revert with InvalidSignature
  await expectRevert(
    union.tx(relayer, "setSharesMultiMeta", [updates, deadline, v, r, s]),
    "InvalidSignature",
    union.iface
  );
});

test("Bug 4b Hardening: ReentrancyGuard blocks native ETH reentrancy on withdrawAll", async () => {
  const env = await createTestEnv();
  const [owner, admin] = env.wallets;
  const tokens = [ethers.ZeroAddress];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  await factory.tx(owner, "createAdminDataUnion", ["guard", "Guard Union", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  const union = env.bind(unionAddr, "FtdpAdminSplitter");

  const attacker = await env.deploy(owner, "ReentrantReceiver", [unionAddr]);
  await union.tx(admin, "setShares", [attacker.address, 100n]);
  await env.sendTx(owner, { to: unionAddr, value: ethers.parseEther("2") });

  await attacker.tx(owner, "attack");
  assert.strictEqual(await attacker.call("attempted"), true);
  assert.strictEqual(await attacker.call("reentrancySucceeded"), false);
  assert.strictEqual(await env.getBalance(attacker.address), ethers.parseEther("2"));
});

test("Bug 5 Feature: Clone-deployed VotesSplitterShare supports custom name/symbol, governance votes, and dynamic mint", async () => {
  const env = await createTestEnv();
  const [owner, admin, , u1, u2] = env.wallets;
  const ftd = await env.deploy(owner, "MockERC20", ["Fair Trade Data", "FTD", 18]);
  const tokens = [ethers.ZeroAddress, ftd.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await ftd.tx(owner, "mint", [owner.address, ethers.parseEther("10000")]);

  await factory.tx(owner, "createVotesDataUnion", [
    "dao-1",
    "FTDP News DAO Union",
    "FNEWS",
    ethers.parseEther("100"),
    u1.address,
    admin.address,
    tokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const splitterAddr = await factory.call("allUnions", 0);
  const info = await factory.call("unionInfo", splitterAddr);
  const splitter = env.bind(splitterAddr, "FtdpERC20Splitter");
  const shareToken = env.bind(info.sharesToken, "VotesSplitterShare");

  assert.strictEqual(await shareToken.call("name"), "FTDP News DAO Union");
  assert.strictEqual(await shareToken.call("symbol"), "FNEWS");

  await shareToken.tx(u1, "delegate", [u1.address]);
  assert.strictEqual(await shareToken.call("getVotes", u1.address), ethers.parseEther("100"));

  await ftd.tx(owner, "transfer", [splitterAddr, ethers.parseEther("100")]);

  // Mint 100 shares to u2 -> 50/50 going forward
  await shareToken.tx(admin, "mint", [u2.address, ethers.parseEther("100")]);
  await shareToken.tx(u2, "delegate", [u2.address]);
  assert.strictEqual(await shareToken.call("getVotes", u2.address), ethers.parseEther("100"));

  await ftd.tx(owner, "transfer", [splitterAddr, ethers.parseEther("100")]);

  assert.strictEqual(await splitter.call("availableAllotment", u1.address, ftd.address), ethers.parseEther("150"));
  assert.strictEqual(await splitter.call("availableAllotment", u2.address, ftd.address), ethers.parseEther("50"));

  await splitter.tx(u1, "withdrawAll", [u1.address, ftd.address]);
  await splitter.tx(u2, "withdrawAll", [u2.address, ftd.address]);
  assert.strictEqual(await ftd.call("balanceOf", u1.address), ethers.parseEther("150"));
  assert.strictEqual(await ftd.call("balanceOf", u2.address), ethers.parseEther("50"));
});

test("FTDP End-to-End: Panorama + Top News Cascading Data Unions + SLS Consent Merkle Proofs + Market Purchase", async () => {
  const env = await createTestEnv(15);
  const [
    ftdfAdmin,
    ftdfTreasury,
    panoramaAdmin,
    panoramaOp,
    panoramaUser1,
    panoramaUser2,
    panoramaUser2ColdWallet,
    panoramaUser3LateJoiner,
    topNewsAdmin,
    topNewsOp,
    topNewsReader1,
    aiBuyerAdmin,
    aiBuyerReaderKey,
    relayer,
  ] = env.wallets;

  const usdc = await env.deploy(ftdfAdmin, "MockERC20", ["USD Coin", "USDC", 6]);
  const ftd = await env.deploy(ftdfAdmin, "MockERC20", ["Fair Trade Data", "FTD", 18]);
  const supportedTokens = [ethers.ZeroAddress, usdc.address, ftd.address];

  await usdc.tx(ftdfAdmin, "mint", [aiBuyerAdmin.address, ethers.parseUnits("100000", 6)]);
  await ftd.tx(ftdfAdmin, "mint", [aiBuyerAdmin.address, ethers.parseEther("100000")]);

  const clientConfig = await env.deploy(ftdfAdmin, "ClientConfigManager", [ftdfAdmin.address]);
  const accessPermissions = await env.deploy(ftdfAdmin, "AccessPermissions", [clientConfig.address, ftdfAdmin.address]);
  const market = await env.deploy(ftdfAdmin, "Market", [clientConfig.address, accessPermissions.address]);
  await accessPermissions.tx(ftdfAdmin, "setAuthorizedMarket", [market.address, true]);

  const factory = await env.deployDataUnionFactory(ftdfAdmin, supportedTokens, ftdfAdmin.address);

  const unionDeploymentId = ethers.keccak256(ethers.toUtf8Bytes("union:news-curation-v1"));
  const buyerDeploymentId = ethers.keccak256(ethers.toUtf8Bytes("buyer:ai-lab-v1"));
  const newsFeedDataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:news-engagement-anon"));

  await clientConfig.tx(ftdfAdmin, "registerDeployment", [unionDeploymentId, ftdfAdmin.address, 0n]);
  await clientConfig.tx(aiBuyerAdmin, "registerDeployment", [buyerDeploymentId, aiBuyerAdmin.address, 0n]);

  // Gasless EIP-712 setKeyMeta granting ROLE_READ to AI Lab's reader key
  const roleRead = await clientConfig.call("ROLE_READ");
  const deadline = env.getTimestamp() + 3600n;
  const keySig = await aiBuyerAdmin.wallet.signTypedData(
    { name: "FTDPClientConfig", version: "1", chainId: CHAIN_ID, verifyingContract: clientConfig.address },
    {
      SetKey: [
        { name: "deploymentId", type: "bytes32" },
        { name: "key", type: "address" },
        { name: "roles", type: "uint256" },
        { name: "expires", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    {
      deploymentId: buyerDeploymentId,
      key: aiBuyerReaderKey.address,
      roles: roleRead,
      expires: 0n,
      nonce: await clientConfig.call("nonces", aiBuyerAdmin.address),
      deadline,
    }
  );
  const parsedKeySig = ethers.Signature.from(keySig);
  await clientConfig.tx(relayer, "setKeyMeta", [
    buyerDeploymentId,
    aiBuyerAdmin.address,
    aiBuyerReaderKey.address,
    roleRead,
    0n,
    deadline,
    parsedKeySig.v,
    parsedKeySig.r,
    parsedKeySig.s,
  ]);

  // Commit user opt-in consent Merkle tree
  const REQUIRED_FLAGS = 6n; // Bit 1 (News Union) | Bit 2 (AI Training)
  const uidOptedIn = ethers.keccak256(ethers.toUtf8Bytes("user:panorama-1"));
  const uidOptedOutOfAI = ethers.keccak256(ethers.toUtf8Bytes("user:panorama-2-no-ai"));
  const doubleHashLeaf = (uid, flags) =>
    ethers.keccak256(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "uint256"], [uid, flags])));
  const leaf0 = doubleHashLeaf(uidOptedIn, 7n);
  const leaf1 = doubleHashLeaf(uidOptedOutOfAI, 3n);
  const tree = buildMerkleTree([leaf0, leaf1]);
  await accessPermissions.tx(ftdfAdmin, "setOptInMerkleRoot", [unionDeploymentId, tree.root]);

  // Deploy Tier-1 Root Data Union + Tier-2 Panorama & Top News AutoPull Sub-Splitters
  await factory.tx(ftdfAdmin, "createAdminDataUnion", [
    "news-root",
    "News & Curation Data Union",
    ftdfAdmin.address,
    supportedTokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const rootUnionAddr = await factory.call("allUnions", 0);
  const rootUnion = env.bind(rootUnionAddr, "FtdpAdminSplitter");

  await factory.tx(panoramaAdmin, "createAdminDataUnion", [
    "panorama-tier2",
    "Panorama Contributor Pool",
    panoramaAdmin.address,
    supportedTokens,
    rootUnionAddr,
    0n,
  ]);
  const panoramaSubAddr = await factory.call("allUnions", 1);
  const panoramaSub = env.bind(panoramaSubAddr, "FtdpAdminSplitter");

  await factory.tx(topNewsAdmin, "createAdminDataUnion", [
    "topnews-tier2",
    "Top News Contributor Pool",
    topNewsAdmin.address,
    supportedTokens,
    rootUnionAddr,
    0n,
  ]);
  const topNewsSubAddr = await factory.call("allUnions", 2);
  const topNewsSub = env.bind(topNewsSubAddr, "FtdpAdminSplitter");

  // Configure Tier-1 (5% FTDF, 55% Panorama, 40% Top News)
  await rootUnion.tx(ftdfAdmin, "setSharesMulti", [[
    { shareholder: ftdfTreasury.address, shares: 500n },
    { shareholder: panoramaSubAddr, shares: 5500n },
    { shareholder: topNewsSubAddr, shares: 4000n },
  ]]);

  // Configure Tier-2 Panorama (30% Op, 40% User1, 30% User2)
  await panoramaSub.tx(panoramaAdmin, "setSharesMulti", [[
    { shareholder: panoramaOp.address, shares: 300n },
    { shareholder: panoramaUser1.address, shares: 400n },
    { shareholder: panoramaUser2.address, shares: 300n },
  ]]);

  // Configure Tier-2 Top News (25% Op, 75% Reader1)
  await topNewsSub.tx(topNewsAdmin, "setSharesMulti", [[
    { shareholder: topNewsOp.address, shares: 250n },
    { shareholder: topNewsReader1.address, shares: 750n },
  ]]);

  // Panorama User 2 sets gasless EIP-712 Beneficiary -> Cold Wallet
  const benSig = await panoramaUser2.wallet.signTypedData(
    { name: "FTDPDataUnion", version: "1", chainId: CHAIN_ID, verifyingContract: panoramaSubAddr },
    {
      SetBeneficiary: [
        { name: "user", type: "address" },
        { name: "beneficiary", type: "address" },
        { name: "deadline", type: "uint256" },
        { name: "nonce", type: "uint256" },
      ],
    },
    {
      user: panoramaUser2.address,
      beneficiary: panoramaUser2ColdWallet.address,
      deadline,
      nonce: await panoramaSub.call("nonces", panoramaUser2.address),
    }
  );
  const parsedBen = ethers.Signature.from(benSig);
  await panoramaSub.tx(relayer, "setBeneficiaryMeta", [
    panoramaUser2.address,
    panoramaUser2ColdWallet.address,
    deadline,
    parsedBen.v,
    parsedBen.r,
    parsedBen.s,
  ]);

  // Post Market offer pointing beneficiary at Tier-1 Root Data Union
  await market.tx(ftdfAdmin, "addOffer", [
    unionDeploymentId,
    newsFeedDataId,
    usdc.address,
    ethers.parseUnits("10", 6), // 10 USDC/sec -> 10,000 USDC for 1000s
    100n,
    86400n * 365n,
    rootUnionAddr,
    REQUIRED_FLAGS,
    roleRead,
  ]);

  // Pre-purchase: reader cannot read
  assert.strictEqual(
    await accessPermissions.call("canRead", aiBuyerReaderKey.address, unionDeploymentId, uidOptedIn, newsFeedDataId, 7n, tree.getProof(0)),
    false
  );

  // Buyer purchases Offer #1 for 10,000 USDC
  const totalCost = ethers.parseUnits("10000", 6);
  await usdc.tx(aiBuyerAdmin, "approve", [market.address, totalCost]);
  await market.tx(aiBuyerAdmin, "purchase", [[1n], buyerDeploymentId, 1000n]);

  // Post-purchase consent enforcement
  assert.strictEqual(
    await accessPermissions.call("canRead", aiBuyerReaderKey.address, unionDeploymentId, uidOptedIn, newsFeedDataId, 7n, tree.getProof(0)),
    true
  );
  assert.strictEqual(
    await accessPermissions.call("canRead", aiBuyerReaderKey.address, unionDeploymentId, uidOptedOutOfAI, newsFeedDataId, 3n, tree.getProof(1)),
    false
  );
  assert.strictEqual(
    await accessPermissions.call("canRead", aiBuyerReaderKey.address, unionDeploymentId, uidOptedOutOfAI, newsFeedDataId, 7n, tree.getProof(1)),
    false
  );

  // Late joiner joins Panorama BEFORE withdrawals -> must NOT dilute prior 5,500 USDC
  await panoramaSub.tx(panoramaAdmin, "setShares", [panoramaUser3LateJoiner.address, 1000n]);
  assert.strictEqual(await panoramaSub.call("availableAllotment", panoramaUser3LateJoiner.address, usdc.address), 0n);

  // Exact cascading withdrawals
  await rootUnion.tx(ftdfTreasury, "withdrawAll", [ftdfTreasury.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", ftdfTreasury.address), ethers.parseUnits("500", 6));

  await panoramaSub.tx(panoramaOp, "withdrawAll", [panoramaOp.address, usdc.address]);
  await panoramaSub.tx(panoramaUser1, "withdrawAll", [panoramaUser1.address, usdc.address]);
  await panoramaSub.tx(panoramaUser2, "withdrawAll", [panoramaUser2.address, usdc.address]);

  assert.strictEqual(await usdc.call("balanceOf", panoramaOp.address), ethers.parseUnits("1650", 6));
  assert.strictEqual(await usdc.call("balanceOf", panoramaUser1.address), ethers.parseUnits("2200", 6));
  assert.strictEqual(await usdc.call("balanceOf", panoramaUser2.address), 0n);
  assert.strictEqual(await usdc.call("balanceOf", panoramaUser2ColdWallet.address), ethers.parseUnits("1650", 6));

  await topNewsSub.tx(topNewsOp, "withdrawAll", [topNewsOp.address, usdc.address]);
  await topNewsSub.tx(topNewsReader1, "withdrawAll", [topNewsReader1.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", topNewsOp.address), ethers.parseUnits("1000", 6));
  assert.strictEqual(await usdc.call("balanceOf", topNewsReader1.address), ethers.parseUnits("3000", 6));

  // Second stream (1000 FTD) -> Panorama gets 550 FTD -> Late joiner (1000/2000 shares) gets 275 FTD!
  await ftd.tx(aiBuyerAdmin, "transfer", [rootUnionAddr, ethers.parseEther("1000")]);
  assert.strictEqual(await panoramaSub.call("availableAllotment", panoramaUser3LateJoiner.address, ftd.address), ethers.parseEther("275"));
  await panoramaSub.tx(panoramaUser3LateJoiner, "withdrawAll", [panoramaUser3LateJoiner.address, ftd.address]);
  assert.strictEqual(await ftd.call("balanceOf", panoramaUser3LateJoiner.address), ethers.parseEther("275"));
});

test("Phase 4 v2: FtdToken cap + FtdAccessStaking Mobile Node threshold & cooldown", async () => {
  const env = await createTestEnv();
  const [owner, treasury, nodeOp] = env.wallets;

  const maxSupply = ethers.parseEther("1000000000");
  const initialMint = ethers.parseEther("1000000");
  const ftd = await env.deploy(owner, "FtdToken", [owner.address, treasury.address, initialMint, maxSupply]);
  assert.strictEqual(await ftd.call("symbol"), "FTD");
  assert.strictEqual(await ftd.call("balanceOf", treasury.address), initialMint);

  // Exceeding maxSupply must revert
  await expectRevert(
    ftd.tx(owner, "mint", [treasury.address, maxSupply]),
    "MaxSupplyExceeded",
    ftd.iface
  );

  // Deploy FtdAccessStaking (read/write = 100 FTD, mobile node = 500 FTD, cooldown = 0s for fast test)
  const staking = await env.deploy(owner, "FtdAccessStaking", [
    ftd.address,
    owner.address,
    ethers.parseEther("100"),
    ethers.parseEther("500"),
    0n,
  ]);

  await ftd.tx(treasury, "transfer", [nodeOp.address, ethers.parseEther("600")]);
  await ftd.tx(nodeOp, "approve", [staking.address, ethers.parseEther("600")]);

  await staking.tx(nodeOp, "stake", [ethers.parseEther("150")]);
  assert.strictEqual(await staking.call("hasNetworkAccess", nodeOp.address), true);
  assert.strictEqual(await staking.call("isActiveMobileNode", nodeOp.address), false);

  await staking.tx(nodeOp, "stake", [ethers.parseEther("400")]);
  assert.strictEqual(await staking.call("isActiveMobileNode", nodeOp.address), true);

  await staking.tx(nodeOp, "requestUnstake", [ethers.parseEther("550")]);
  assert.strictEqual(await staking.call("hasNetworkAccess", nodeOp.address), false);
  await staking.tx(nodeOp, "withdrawUnstaked");
  assert.strictEqual(await ftd.call("balanceOf", nodeOp.address), ethers.parseEther("600"));
});

test("Phase 4 v2: DataUnionGovernor wired to VotesSplitterShare enables on-chain DAO proposals & voting", async () => {
  const env = await createTestEnv();
  const [owner, member1] = env.wallets;
  const ftd = await env.deploy(owner, "MockERC20", ["Fair Trade Data", "FTD", 18]);
  const tokens = [ethers.ZeroAddress, ftd.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  await factory.tx(owner, "createVotesDataUnion", [
    "gov-union-1",
    "FTDP Governed Union",
    "FDUV",
    ethers.parseEther("1000"),
    member1.address,
    owner.address,
    tokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const splitterAddr = await factory.call("allUnions", 0);
  const info = await factory.call("unionInfo", splitterAddr);
  const shareToken = env.bind(info.sharesToken, "VotesSplitterShare");

  // Delegate voting power to member1
  await shareToken.tx(member1, "delegate", [member1.address]);

  // Deploy OpenZeppelin v5 DataUnionGovernor with 1-block delay, 5-block period, 10% quorum
  const governor = await env.deploy(owner, "DataUnionGovernor", [
    "FTDP Union DAO",
    info.sharesToken,
    1n,
    5n,
    0n,
    10n,
  ]);

  const description = "Proposal #1: Ratify News Data Union pricing policy";
  const calldata = "0x";
  await governor.tx(member1, "propose", [[splitterAddr], [0n], [calldata], description]);
  const proposalId = await governor.call("hashProposal", [splitterAddr], [0n], [calldata], ethers.id(description));

  // Advance 1 block past votingDelay by performing a harmless tx, then cast FOR vote (support = 1)
  await shareToken.tx(member1, "delegate", [member1.address]);
  await governor.tx(member1, "castVote", [proposalId, 1n]);

  const votes = await governor.call("proposalVotes", proposalId);
  assert.strictEqual(votes.forVotes, ethers.parseEther("1000"));
});

test("Phase 4 v2: ComputeToDataEscrow enforces AccessPermissions, pays Data Union on attestation, and refunds expired jobs", async () => {
  const env = await createTestEnv(10);
  const [owner, grantorAdmin, worker, buyerAdmin, contributor1, contributor2] = env.wallets;

  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);

  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const escrow = await env.deploy(owner, "ComputeToDataEscrow", [clientConfig.address, accessPermissions.address, owner.address]);
  await escrow.tx(owner, "setAuthorizedWorker", [worker.address, true]);

  const factory = await env.deployDataUnionFactory(owner, [ethers.ZeroAddress, usdc.address], owner.address);
  await factory.tx(grantorAdmin, "createAdminDataUnion", ["c2d-union", "C2D Union", grantorAdmin.address, [ethers.ZeroAddress, usdc.address], ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  const union = env.bind(unionAddr, "FtdpAdminSplitter");
  await union.tx(grantorAdmin, "setSharesMulti", [[
    { shareholder: contributor1.address, shares: 600n },
    { shareholder: contributor2.address, shares: 400n },
  ]]);

  const grantorDepId = ethers.keccak256(ethers.toUtf8Bytes("deployment:c2d-grantor"));
  const buyerDepId = ethers.keccak256(ethers.toUtf8Bytes("deployment:c2d-buyer"));
  const dataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:c2d-news"));
  const algoHash = ethers.keccak256(ethers.toUtf8Bytes("algo:topic-velocity-v1"));

  await clientConfig.tx(grantorAdmin, "registerDeployment", [grantorDepId, grantorAdmin.address, 0n]);
  await clientConfig.tx(buyerAdmin, "registerDeployment", [buyerDepId, buyerAdmin.address, 0n]);

  // FTDP-H2: grantor admin registers canonical Data Union beneficiary for grantorDepId
  await escrow.tx(grantorAdmin, "setDeploymentBeneficiary", [grantorDepId, unionAddr]);

  const fee = ethers.parseUnits("2000", 6);
  await usdc.tx(buyerAdmin, "approve", [escrow.address, ethers.parseUnits("5000", 6)]);

  // Without AccessPermissions grant -> submitJob MUST revert with NoActiveAccessGrant
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDepId, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 3600n]),
    "NoActiveAccessGrant",
    escrow.iface
  );

  // Grant active read permission to buyer deployment
  await accessPermissions.tx(grantorAdmin, "setPermissions", [grantorDepId, buyerDepId, dataId, 2n, 4n, env.getTimestamp() + 7200n]);

  // Job #1: Submit -> Worker completes -> 2,000 USDC streams into Data Union -> contributors claim 1,200 & 800 USDC!
  await escrow.tx(buyerAdmin, "submitJob", [grantorDepId, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 3600n]);
  const resultCidHash = ethers.keccak256(ethers.toUtf8Bytes("ipfs://bafyresult1"));
  const attestationHash = ethers.keccak256(ethers.toUtf8Bytes("tee-quote-1"));
  await escrow.tx(worker, "completeJob", [1n, resultCidHash, attestationHash]);

  await union.tx(contributor1, "withdrawAll", [contributor1.address, usdc.address]);
  await union.tx(contributor2, "withdrawAll", [contributor2.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", contributor1.address), ethers.parseUnits("1200", 6));
  assert.strictEqual(await usdc.call("balanceOf", contributor2.address), ethers.parseUnits("800", 6));

  // Job #2: Submit with short deadline (15s) -> advance 2 blocks (+24s) -> refundExpiredJob returns 1,000 USDC to buyer!
  const refundFee = ethers.parseUnits("1000", 6);
  const shortDeadline = env.getTimestamp() + 15n;
  await escrow.tx(buyerAdmin, "submitJob", [grantorDepId, dataId, algoHash, usdc.address, refundFee, unionAddr, shortDeadline]);
  const balBeforeRefund = await usdc.call("balanceOf", buyerAdmin.address);
  // 2 blocks pass (12s each) during refund tx; run 1 no-op approve first to ensure block.timestamp >= shortDeadline
  await usdc.tx(buyerAdmin, "approve", [escrow.address, 0n]);
  await escrow.tx(buyerAdmin, "refundExpiredJob", [2n]);
  assert.strictEqual(await usdc.call("balanceOf", buyerAdmin.address), balBeforeRefund + refundFee);
});

test("3-Tier Cascading AutoPull Data Union: Tier-1 Root -> Tier-2 Comment Protocol -> Tier-3 Top News & RateMyVideo", async () => {
  const env = await createTestEnv();
  const [admin, ftdfTreasury, panoramaPool, streamyPool, topNewsUser, rmvUser, payer] = env.wallets;

  const usdc = await env.deploy(admin, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(admin, "mint", [payer.address, ethers.parseUnits("100000", 6)]);
  const tokens = [ethers.ZeroAddress, usdc.address];

  const factory = await env.deployDataUnionFactory(admin, tokens, admin.address);

  // Tier-1 Root
  await factory.tx(admin, "createAdminDataUnion", ["root", "FTDP Root", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const rootAddr = await factory.call("allUnions", 0);
  const root = env.bind(rootAddr, "FtdpAdminSplitter");

  // Tier-2 Comment Protocol (upstream = root)
  await factory.tx(admin, "createAdminDataUnion", ["comment-t2", "Comment Protocol", admin.address, tokens, rootAddr, 0n]);
  const commentAddr = await factory.call("allUnions", 1);
  const comment = env.bind(commentAddr, "FtdpAdminSplitter");

  // Tier-3 Top News & RateMyVideo (upstream = comment)
  await factory.tx(admin, "createAdminDataUnion", ["topnews-t3", "Top News", admin.address, tokens, commentAddr, 0n]);
  const topNewsAddr = await factory.call("allUnions", 2);
  const topNews = env.bind(topNewsAddr, "FtdpAdminSplitter");

  await factory.tx(admin, "createAdminDataUnion", ["rmv-t3", "RateMyVideo", admin.address, tokens, commentAddr, 0n]);
  const rmvAddr = await factory.call("allUnions", 3);
  const rmv = env.bind(rmvAddr, "FtdpAdminSplitter");

  // Tier-1 weights: 5% FTDF, 35% Panorama, 25% Streamy, 35% Comment Protocol
  await root.tx(admin, "setSharesMulti", [[
    { shareholder: ftdfTreasury.address, shares: 500n },
    { shareholder: panoramaPool.address, shares: 3500n },
    { shareholder: streamyPool.address, shares: 2500n },
    { shareholder: commentAddr, shares: 3500n },
  ]]);

  // Tier-2 Comment Protocol weights: 55% Top News, 45% RateMyVideo
  await comment.tx(admin, "setSharesMulti", [[
    { shareholder: topNewsAddr, shares: 5500n },
    { shareholder: rmvAddr, shares: 4500n },
  ]]);

  // Tier-3 contributors: 100% Top News user, 100% RateMyVideo user
  await topNews.tx(admin, "setShares", [topNewsUser.address, 1000n]);
  await rmv.tx(admin, "setShares", [rmvUser.address, 1000n]);

  // Stream 10,000 USDC into Tier-1 Root
  // Expected:
  //   FTDF = 500 USDC
  //   Panorama = 3,500 USDC
  //   Streamy = 2,500 USDC
  //   Comment Protocol (Tier-2) = 3,500 USDC
  //     -> Top News (Tier-3, 55% of 3,500) = 1,925 USDC
  //     -> RateMyVideo (Tier-3, 45% of 3,500) = 1,575 USDC
  await usdc.tx(payer, "transfer", [rootAddr, ethers.parseUnits("10000", 6)]);

  // Single O(1) withdrawAll() at Tier-3 triggers cascading AutoPull: Tier-3 -> Tier-2 -> Tier-1!
  await topNews.tx(topNewsUser, "withdrawAll", [topNewsUser.address, usdc.address]);
  await rmv.tx(rmvUser, "withdrawAll", [rmvUser.address, usdc.address]);
  await root.tx(ftdfTreasury, "withdrawAll", [ftdfTreasury.address, usdc.address]);
  await root.tx(panoramaPool, "withdrawAll", [panoramaPool.address, usdc.address]);
  await root.tx(streamyPool, "withdrawAll", [streamyPool.address, usdc.address]);

  assert.strictEqual(await usdc.call("balanceOf", ftdfTreasury.address), ethers.parseUnits("500", 6));
  assert.strictEqual(await usdc.call("balanceOf", panoramaPool.address), ethers.parseUnits("3500", 6));
  assert.strictEqual(await usdc.call("balanceOf", streamyPool.address), ethers.parseUnits("2500", 6));
  assert.strictEqual(await usdc.call("balanceOf", topNewsUser.address), ethers.parseUnits("1925", 6));
  assert.strictEqual(await usdc.call("balanceOf", rmvUser.address), ethers.parseUnits("1575", 6));

  // Zero dust trapped across all 4 cascading splitters
  assert.strictEqual(await usdc.call("balanceOf", rootAddr), 0n);
  assert.strictEqual(await usdc.call("balanceOf", commentAddr), 0n);
  assert.strictEqual(await usdc.call("balanceOf", topNewsAddr), 0n);
  assert.strictEqual(await usdc.call("balanceOf", rmvAddr), 0n);
});

test("Audit Remediation (FTDP-H1): blocks permissionless key hijacking and cleanly unbinds on revoke", async () => {
  const env = await createTestEnv(6);
  const [owner, victimAdmin, attackerAdmin, victimKey] = env.wallets;
  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);

  const victimDep = ethers.keccak256(ethers.toUtf8Bytes("dep:victim"));
  const attackerDep = ethers.keccak256(ethers.toUtf8Bytes("dep:attacker"));
  const dummyDep = ethers.keccak256(ethers.toUtf8Bytes("dep:dummy"));

  await clientConfig.tx(victimAdmin, "registerDeployment", [victimDep, victimAdmin.address, 0n]);
  await clientConfig.tx(victimAdmin, "setKey", [victimDep, victimKey.address, 4n, 0n]);
  await clientConfig.tx(attackerAdmin, "registerDeployment", [attackerDep, attackerAdmin.address, 0n]);

  // Attacker cannot steal victimAdmin via registerDeployment
  await expectRevert(
    clientConfig.tx(attackerAdmin, "registerDeployment", [dummyDep, victimAdmin.address, 0n]),
    "KeyAlreadyBound",
    clientConfig.iface
  );

  // Attacker cannot steal victimKey via setKey
  await expectRevert(
    clientConfig.tx(attackerAdmin, "setKey", [attackerDep, victimKey.address, 4n, 0n]),
    "KeyAlreadyBound",
    clientConfig.iface
  );

  // Victim revoking roles (roles == 0) cleanly unbinds victimKey so it can join another deployment
  await clientConfig.tx(victimAdmin, "setKey", [victimDep, victimKey.address, 0n, 0n]);
  assert.strictEqual(await clientConfig.call("getDeploymentId", victimKey.address), ethers.ZeroHash);
  await clientConfig.tx(attackerAdmin, "setKey", [attackerDep, victimKey.address, 4n, 0n]);
  assert.strictEqual(await clientConfig.call("getDeploymentId", victimKey.address), attackerDep);

  // Finding #1 extra coverage: EIP-712 setKeyMeta blocks unauthorized cross-deployment hijacking,
  // while an admin of BOTH deployments (or contract owner) CAN move a bound key directly.
  const domain = {
    name: "FTDPClientConfig",
    version: "1",
    chainId: CHAIN_ID,
    verifyingContract: clientConfig.address,
  };
  const types = {
    SetKey: [
      { name: "deploymentId", type: "bytes32" },
      { name: "key", type: "address" },
      { name: "roles", type: "uint256" },
      { name: "expires", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const deadline = env.getTimestamp() + 3600n;
  // Re-bind victimKey to victimDep first via attacker revoking -> victim binding
  await clientConfig.tx(attackerAdmin, "setKey", [attackerDep, victimKey.address, 0n, 0n]);
  await clientConfig.tx(victimAdmin, "setKey", [victimDep, victimKey.address, 4n, 0n]);

  // Attacker signing setKeyMeta for attackerDep cannot steal victimKey bound to victimDep
  const attackerNonce = await clientConfig.call("nonces", attackerAdmin.address);
  const badSig = await attackerAdmin.wallet.signTypedData(domain, types, {
    deploymentId: attackerDep,
    key: victimKey.address,
    roles: 4n,
    expires: 0n,
    nonce: attackerNonce,
    deadline,
  });
  const parsedBad = ethers.Signature.from(badSig);
  await expectRevert(
    clientConfig.tx(owner, "setKeyMeta", [
      attackerDep,
      attackerAdmin.address,
      victimKey.address,
      4n,
      0n,
      deadline,
      parsedBad.v,
      parsedBad.r,
      parsedBad.s,
    ]),
    "KeyAlreadyBound",
    clientConfig.iface
  );

  // Protocol owner (who can admin both victimDep and attackerDep) CAN move a bound key directly via _setKey
  await clientConfig.tx(owner, "setKey", [attackerDep, victimKey.address, 4n, 0n]);
  assert.strictEqual(await clientConfig.call("getDeploymentId", victimKey.address), attackerDep);
});

test("Audit Remediation (FTDP-H2): blocks buyer self-beneficiary routing and fee-on-transfer tokens", async () => {
  const env = await createTestEnv(6);
  const [owner, grantorAdmin, buyerAdmin, worker] = env.wallets;

  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const fot = await env.deploy(owner, "MockFeeOnTransferERC20", ["Tax Token", "TAX", 6]);
  await usdc.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);
  await fot.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);

  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const escrow = await env.deploy(owner, "ComputeToDataEscrow", [clientConfig.address, accessPermissions.address, owner.address]);
  const factory = await env.deployDataUnionFactory(owner, [ethers.ZeroAddress, usdc.address], owner.address);
  await factory.tx(grantorAdmin, "createAdminDataUnion", ["h2-union", "H2 Union", grantorAdmin.address, [ethers.ZeroAddress, usdc.address], ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);

  const grantorDep = ethers.keccak256(ethers.toUtf8Bytes("dep:h2-grantor"));
  const buyerDep = ethers.keccak256(ethers.toUtf8Bytes("dep:h2-buyer"));
  const dataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:h2"));
  const algoHash = ethers.keccak256(ethers.toUtf8Bytes("algo:h2"));

  await clientConfig.tx(grantorAdmin, "registerDeployment", [grantorDep, grantorAdmin.address, 0n]);
  await clientConfig.tx(buyerAdmin, "registerDeployment", [buyerDep, buyerAdmin.address, 0n]);
  await accessPermissions.tx(grantorAdmin, "setPermissions", [grantorDep, buyerDep, dataId, 0n, 4n, env.getTimestamp() + 7200n]);

  const fee = ethers.parseUnits("1000", 6);
  await usdc.tx(buyerAdmin, "approve", [escrow.address, fee]);
  await fot.tx(buyerAdmin, "approve", [escrow.address, fee]);

  // Must revert if beneficiary is not configured yet
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 3600n]),
    "BeneficiaryNotConfigured",
    escrow.iface
  );

  // Grantor registers canonical Data Union beneficiary
  await escrow.tx(grantorAdmin, "setDeploymentBeneficiary", [grantorDep, unionAddr]);

  // Buyer routing payout to themselves MUST revert with BeneficiaryMismatch
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, buyerAdmin.address, env.getTimestamp() + 3600n]),
    "BeneficiaryMismatch",
    escrow.iface
  );

  // Fee-on-transfer token MUST revert with FeeOnTransferNotSupported
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, fot.address, fee, unionAddr, env.getTimestamp() + 3600n]),
    "FeeOnTransferNotSupported",
    escrow.iface
  );

  // Passing address(0) resolves cleanly to registered unionAddr and pays it on completion
  await escrow.tx(owner, "setAuthorizedWorker", [worker.address, true]);
  await escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, ethers.ZeroAddress, env.getTimestamp() + 3600n]);
  await escrow.tx(worker, "completeJob", [1n, ethers.keccak256(ethers.toUtf8Bytes("cid")), ethers.keccak256(ethers.toUtf8Bytes("att"))]);
  assert.strictEqual(await usdc.call("balanceOf", unionAddr), fee);

  // Finding #2 extra coverage: unauthorized caller cannot overwrite deployment beneficiary;
  // native ETH job also rejects mismatched beneficiary; ERC-20 job rejects non-zero msg.value.
  await expectRevert(
    escrow.tx(buyerAdmin, "setDeploymentBeneficiary", [grantorDep, buyerAdmin.address]),
    "Unauthorized",
    escrow.iface
  );
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, ethers.ZeroAddress, ethers.parseEther("0.1"), buyerAdmin.address, env.getTimestamp() + 3600n], ethers.parseEther("0.1")),
    "BeneficiaryMismatch",
    escrow.iface
  );
  await usdc.tx(buyerAdmin, "approve", [escrow.address, fee]);
  await expectRevert(
    escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 3600n], 1n),
    "InvalidParams",
    escrow.iface
  );
});

test("Audit Remediation (FTDP-H3): 1e30 RPS + ceiling accounting eliminates rounding trap for 1M and 1B 18-dec shares", async () => {
  const env = await createTestEnv(5);
  const [owner, admin, holder1, holder2] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("100000", 6)]);

  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  // Case 1: 1M 18-decimal shares (1e24) with 1.9 USDC deposit
  await factory.tx(admin, "createVotesDataUnion", [
    "h3-1m", "H3 1M", "H3M", ethers.parseEther("1000000"), holder1.address, admin.address, tokens, ethers.ZeroAddress, 0n,
  ]);
  const splitter1mAddr = await factory.call("allUnions", 0);
  const splitter1m = env.bind(splitter1mAddr, "FtdpERC20Splitter");

  const dep1 = ethers.parseUnits("1.9", 6);
  await usdc.tx(owner, "transfer", [splitter1mAddr, dep1]);
  await splitter1m.tx(owner, "saveRPS", []);
  await splitter1m.tx(owner, "saveRPS", []); // idempotent
  const claim1m = await splitter1m.call("availableAllotment", holder1.address, usdc.address);
  assert.ok(dep1 - claim1m <= 1n, `Expected within 1 wei, got loss ${dep1 - claim1m}`);

  // Case 2: 1B 18-decimal shares (1e27) with 500 USDC deposit split 50/50
  await factory.tx(admin, "createVotesDataUnion", [
    "h3-1b", "H3 1B", "H3B", ethers.parseEther("500000000"), holder1.address, admin.address, tokens, ethers.ZeroAddress, 0n,
  ]);
  const splitter1bAddr = await factory.call("allUnions", 1);
  const info1b = await factory.call("unionInfo", splitter1bAddr);
  const share1b = env.bind(info1b.sharesToken, "VotesSplitterShare");
  await share1b.tx(admin, "mint", [holder2.address, ethers.parseEther("500000000")]);
  const splitter1b = env.bind(splitter1bAddr, "FtdpERC20Splitter");

  const dep2 = ethers.parseUnits("500", 6);
  await usdc.tx(owner, "transfer", [splitter1bAddr, dep2]);
  await splitter1b.tx(owner, "saveRPS", []);
  await splitter1b.tx(owner, "saveRPS", []); // idempotent
  const c1 = await splitter1b.call("availableAllotment", holder1.address, usdc.address);
  const c2 = await splitter1b.call("availableAllotment", holder2.address, usdc.address);
  assert.ok(dep2 - (c1 + c2) <= 1n, `Expected within 1 wei, got loss ${dep2 - (c1 + c2)}`);
});

test("Audit Remediation (FTDP-M1): pre-funded AdminControlledSplitter parks unallocated funds and splits 50/50 on release", async () => {
  const env = await createTestEnv(5);
  const [owner, admin, memberA, memberB] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("10000", 6)]);
  const tokens = [ethers.ZeroAddress, usdc.address];

  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await factory.tx(admin, "createAdminDataUnion", ["m1-seq", "M1 Seq", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const seqAddr = await factory.call("allUnions", 0);
  const seq = env.bind(seqAddr, "FtdpAdminSplitter");

  // Pre-fund 1,000 USDC while totalShares == 0
  const preFund = ethers.parseUnits("1000", 6);
  await usdc.tx(owner, "transfer", [seqAddr, preFund]);

  // Add Member A then Member B sequentially -> Member A MUST NOT capture 100%
  await seq.tx(admin, "setShares", [memberA.address, 500n]);
  await seq.tx(admin, "setShares", [memberB.address, 500n]);
  assert.strictEqual(await seq.call("unallocated", usdc.address), preFund);
  assert.strictEqual(await seq.call("availableAllotment", memberA.address, usdc.address), 0n);
  assert.strictEqual(await seq.call("availableAllotment", memberB.address, usdc.address), 0n);

  // Release unallocated -> exact 50/50 split!
  await seq.tx(admin, "releaseUnallocated()", []);
  assert.strictEqual(await seq.call("unallocated", usdc.address), 0n);
  assert.strictEqual(await seq.call("availableAllotment", memberA.address, usdc.address), ethers.parseUnits("500", 6));
  assert.strictEqual(await seq.call("availableAllotment", memberB.address, usdc.address), ethers.parseUnits("500", 6));

  // Same test with setSharesMulti batch
  await factory.tx(admin, "createAdminDataUnion", ["m1-batch", "M1 Batch", admin.address, tokens, ethers.ZeroAddress, 0n]);
  const batchAddr = await factory.call("allUnions", 1);
  const batch = env.bind(batchAddr, "FtdpAdminSplitter");
  await usdc.tx(owner, "transfer", [batchAddr, preFund]);
  await batch.tx(admin, "setSharesMulti", [[
    { shareholder: memberA.address, shares: 500n },
    { shareholder: memberB.address, shares: 500n },
  ]]);
  await batch.tx(admin, "releaseUnallocated()", []);
  assert.strictEqual(await batch.call("availableAllotment", memberA.address, usdc.address), ethers.parseUnits("500", 6));
  assert.strictEqual(await batch.call("availableAllotment", memberB.address, usdc.address), ethers.parseUnits("500", 6));

  // Finding #5 & Low-severity extra coverage:
  // 1) Non-owner cannot call releaseUnallocated; zero-share splitter reverts NoActiveShares
  // 2) Unequal shares (75/25) with CONFIG_REQUIRE_SELF_WITHDRAW blocks third-party withdraw calls
  await factory.tx(admin, "createAdminDataUnion", ["m1-self", "M1 Self", admin.address, tokens, ethers.ZeroAddress, 1n]);
  const selfAddr = await factory.call("allUnions", 2);
  const selfSplitter = env.bind(selfAddr, "FtdpAdminSplitter");
  await usdc.tx(owner, "transfer", [selfAddr, preFund]);

  await expectRevert(selfSplitter.tx(memberA, "releaseUnallocated()", []), "NotOwner", selfSplitter.iface);
  await expectRevert(selfSplitter.tx(admin, "releaseUnallocated()", []), "NoActiveShares", selfSplitter.iface);

  await selfSplitter.tx(admin, "setSharesMulti", [[
    { shareholder: memberA.address, shares: 750n },
    { shareholder: memberB.address, shares: 250n },
  ]]);
  await selfSplitter.tx(admin, "releaseUnallocated()", []);
  assert.strictEqual(await selfSplitter.call("availableAllotment", memberA.address, usdc.address), ethers.parseUnits("750", 6));
  assert.strictEqual(await selfSplitter.call("availableAllotment", memberB.address, usdc.address), ethers.parseUnits("250", 6));

  // CONFIG_REQUIRE_SELF_WITHDRAW (1): third party cannot force withdrawal for memberA, but memberA succeeds
  await expectRevert(
    selfSplitter.tx(memberB, "withdrawAll", [memberA.address, usdc.address]),
    "WithdrawProhibited",
    selfSplitter.iface
  );
  await selfSplitter.tx(memberA, "withdrawAll", [memberA.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", memberA.address), ethers.parseUnits("750", 6));
});

test("Audit Remediation (FTDP-M2 & FTDP-L1): blocks unauthorized/conflicting Market.purchase and rejects Merkle second-preimage forgery", async () => {
  const env = await createTestEnv(6);
  const [owner, grantorAdmin, buyerAdmin, attacker] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);
  await usdc.tx(owner, "mint", [attacker.address, ethers.parseUnits("10000", 6)]);

  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const market = await env.deploy(owner, "Market", [clientConfig.address, accessPermissions.address]);
  await accessPermissions.tx(owner, "setAuthorizedMarket", [market.address, true]);

  const grantorDep = ethers.keccak256(ethers.toUtf8Bytes("dep:m2-grantor"));
  const buyerDep = ethers.keccak256(ethers.toUtf8Bytes("dep:m2-buyer"));
  const attackerDep = ethers.keccak256(ethers.toUtf8Bytes("dep:m2-attacker"));
  const dataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:m2"));

  await clientConfig.tx(grantorAdmin, "registerDeployment", [grantorDep, grantorAdmin.address, 0n]);
  await clientConfig.tx(buyerAdmin, "registerDeployment", [buyerDep, buyerAdmin.address, 0n]);
  await clientConfig.tx(attacker, "registerDeployment", [attackerDep, attacker.address, 0n]);

  const roleRead = await clientConfig.call("ROLE_READ");
  await market.tx(grantorAdmin, "addOffer", [grantorDep, dataId, usdc.address, 10n, 10n, 10000n, grantorAdmin.address, 2n, roleRead]);
  await market.tx(grantorAdmin, "addOffer", [grantorDep, dataId, usdc.address, 1n, 10n, 10000n, grantorAdmin.address, 6n, roleRead]);

  await usdc.tx(buyerAdmin, "approve", [market.address, ethers.parseUnits("5000", 6)]);
  await usdc.tx(attacker, "approve", [market.address, ethers.parseUnits("5000", 6)]);

  // FTDP-M2a: Attacker cannot purchase on behalf of victim's buyerDep
  await expectRevert(
    market.tx(attacker, "purchase", [[1n], buyerDep, 100n]),
    "Unauthorized",
    market.iface
  );

  // Legitimate buyer purchases offer #1 (requiredFlags = 2) for 1000s
  await market.tx(buyerAdmin, "purchase", [[1n], buyerDep, 1000n]);

  // FTDP-M2b: Buying incompatible offer #2 (requiredFlags = 6) while offer #1 grant is active MUST revert
  await expectRevert(
    market.tx(buyerAdmin, "purchase", [[2n], buyerDep, 10n]),
    "ConflictingActiveGrant",
    market.iface
  );

  // Finding #6 extra coverage:
  // 1) Same requiredFlags (2) but conflicting readRoles (ROLE_READ | ROLE_WRITE = 12) MUST revert ConflictingActiveGrant
  // 2) Compatible renewal (same offer #1) extends existing.expires by +duration
  // 3) Unbound wallet reverts Unauthorized, while a member key of buyerDep CAN purchase
  const roleWrite = await clientConfig.call("ROLE_WRITE");
  await market.tx(grantorAdmin, "addOffer", [grantorDep, dataId, usdc.address, 5n, 10n, 10000n, grantorAdmin.address, 2n, roleRead | roleWrite]);
  await expectRevert(
    market.tx(buyerAdmin, "purchase", [[3n], buyerDep, 10n]),
    "ConflictingActiveGrant",
    market.iface
  );

  const grantBeforeRenew = await accessPermissions.call("getPermissions", grantorDep, buyerDep, dataId);
  const buyerReader = env.wallets[4];
  const unboundUser = env.wallets[5];
  await usdc.tx(owner, "mint", [buyerReader.address, ethers.parseUnits("1000", 6)]);
  await usdc.tx(owner, "mint", [unboundUser.address, ethers.parseUnits("1000", 6)]);
  await usdc.tx(buyerReader, "approve", [market.address, ethers.parseUnits("1000", 6)]);
  await usdc.tx(unboundUser, "approve", [market.address, ethers.parseUnits("1000", 6)]);

  await expectRevert(
    market.tx(unboundUser, "purchase", [[1n], buyerDep, 50n]),
    "Unauthorized",
    market.iface
  );
  // M5: ROLE_READ-only key MUST revert Unauthorized on Market.purchase; ROLE_GRANT key succeeds.
  await clientConfig.tx(buyerAdmin, "setKey", [buyerDep, buyerReader.address, roleRead, 0n]);
  await expectRevert(
    market.tx(buyerReader, "purchase", [[1n], buyerDep, 50n]),
    "Unauthorized",
    market.iface
  );
  const roleGrant = await clientConfig.call("ROLE_GRANT");
  await clientConfig.tx(buyerAdmin, "setKey", [buyerDep, buyerReader.address, roleGrant, 0n]);
  await market.tx(buyerReader, "purchase", [[1n], buyerDep, 50n]);
  const grantAfterRenew = await accessPermissions.call("getPermissions", grantorDep, buyerDep, dataId);
  assert.strictEqual(grantAfterRenew.expires, grantBeforeRenew.expires + 50n);

  // FTDP-L1: Internal node pair (64 bytes) MUST fail verification as a leaf while double-hashed leaves pass
  const uidA = ethers.keccak256(ethers.toUtf8Bytes("uA"));
  const uidB = ethers.keccak256(ethers.toUtf8Bytes("uB"));
  const uidC = ethers.keccak256(ethers.toUtf8Bytes("uC"));
  const uidD = ethers.keccak256(ethers.toUtf8Bytes("uD"));
  const leaves = [
    hashConsentLeaf(uidA, 7n),
    hashConsentLeaf(uidB, 7n),
    hashConsentLeaf(uidC, 7n),
    hashConsentLeaf(uidD, 7n),
  ];
  const tree = buildMerkleTree(leaves);
  await accessPermissions.tx(grantorAdmin, "setOptInMerkleRoot", [grantorDep, tree.root]);

  // Valid double-hashed leaf passes
  assert.strictEqual(
    await accessPermissions.call("canRead", buyerAdmin.address, grantorDep, uidA, dataId, 7n, tree.getProof(0)),
    true
  );

  // Second-preimage forgery attempt: treat sorted leaf pair (leaves[0], leaves[1]) as (uid, merkleFlags) with sibling internal node!
  const [lo, hi] = BigInt(leaves[0]) <= BigInt(leaves[1]) ? [leaves[0], leaves[1]] : [leaves[1], leaves[0]];
  const siblingInternal = BigInt(leaves[2]) <= BigInt(leaves[3])
    ? ethers.solidityPackedKeccak256(["bytes32", "bytes32"], [leaves[2], leaves[3]])
    : ethers.solidityPackedKeccak256(["bytes32", "bytes32"], [leaves[3], leaves[2]]);
  assert.strictEqual(
    await accessPermissions.call("canRead", buyerAdmin.address, grantorDep, lo, dataId, BigInt(hi), [siblingInternal]),
    false
  );
});

test("Factory-Cloned ERC20SharesSplitter: admin can releaseUnallocated & recoverFrozenTokens while non-admins revert", async () => {
  const env = await createTestEnv(8);
  const [owner, admin, memberA, memberB, attacker, newAdmin] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const stray = await env.deploy(owner, "MockERC20", ["Stray Token", "STRAY", 18]);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("10000", 6)]);
  await stray.tx(owner, "mint", [owner.address, ethers.parseEther("500")]);

  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  // Create Votes Data Union with 0 initialSupply so totalShares == 0 initially, minter = admin
  await factory.tx(owner, "createVotesDataUnion", [
    "clone-admin-test",
    "Clone Admin Votes",
    "CAV",
    0n,
    ethers.ZeroAddress,
    admin.address,
    tokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const splitterAddr = await factory.call("allUnions", 0);
  const info = await factory.call("unionInfo", splitterAddr);
  const splitter = env.bind(splitterAddr, "FtdpERC20Splitter");
  const shareToken = env.bind(info.sharesToken, "VotesSplitterShare");

  // Verify admin was set to admin (NOT address(0) or factory)
  assert.strictEqual(await splitter.call("admin"), admin.address);

  // Pre-fund 1000 USDC while totalShares == 0 + send 500 stray (unsupported) tokens
  const preFund = ethers.parseUnits("1000", 6);
  const strayAmt = ethers.parseEther("500");
  await usdc.tx(owner, "transfer", [splitterAddr, preFund]);
  await stray.tx(owner, "transfer", [splitterAddr, strayAmt]);

  // Mint shares 50/50 -> pre-funded USDC is parked in unallocated (memberA does NOT capture 100%)
  await shareToken.tx(admin, "mint", [memberA.address, ethers.parseEther("50")]);
  await shareToken.tx(admin, "mint", [memberB.address, ethers.parseEther("50")]);
  assert.strictEqual(await splitter.call("unallocated", usdc.address), preFund);
  assert.strictEqual(await splitter.call("availableAllotment", memberA.address, usdc.address), 0n);

  // Non-admin cannot releaseUnallocated, recoverNonSplitToken, or transferAdmin
  await expectRevert(splitter.tx(attacker, "releaseUnallocated()", []), "NotAdmin", splitter.iface);
  await expectRevert(splitter.tx(attacker, "recoverNonSplitToken", [stray.address, attacker.address, strayAmt]), "NotAdmin", splitter.iface);
  await expectRevert(splitter.tx(attacker, "transferAdmin", [attacker.address]), "NotAdmin", splitter.iface);

  // Admin releases unallocated -> exact 50/50 split (500 USDC each)
  await splitter.tx(admin, "releaseUnallocated()", []);
  assert.strictEqual(await splitter.call("availableAllotment", memberA.address, usdc.address), ethers.parseUnits("500", 6));
  assert.strictEqual(await splitter.call("availableAllotment", memberB.address, usdc.address), ethers.parseUnits("500", 6));

  // Admin cannot recover supported token (USDC), CAN recover stray unsupported token
  await expectRevert(
    splitter.tx(admin, "recoverNonSplitToken", [usdc.address, admin.address, 1n]),
    "TokenIsSupported",
    splitter.iface
  );
  await splitter.tx(admin, "recoverNonSplitToken", [stray.address, admin.address, strayAmt]);
  assert.strictEqual(await stray.call("balanceOf", admin.address), strayAmt);

  // 2-step admin handoff via transferAdmin + acceptAdmin works and revokes old admin
  await splitter.tx(admin, "transferAdmin", [newAdmin.address]);
  assert.strictEqual(await splitter.call("admin"), admin.address);
  await splitter.tx(newAdmin, "acceptAdmin", []);
  assert.strictEqual(await splitter.call("admin"), newAdmin.address);
  await expectRevert(splitter.tx(admin, "releaseUnallocated()", []), "NotAdmin", splitter.iface);
});

test("PrivateDataUnionRegistry: recipient-bound invites, revoke, replay guard, pause, invalid splitter & 2-step admin", async () => {
  const env = await createTestEnv(8);
  const [owner, unionAdmin, memberA, buyerA, outsider, newAdmin] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  await factory.tx(unionAdmin, "createAdminDataUnion", [
    "private-enterprise-1",
    "US Retail Media Private Union",
    unionAdmin.address,
    tokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const splitterAddr = await factory.call("allUnions", 0);
  const registry = await env.deploy(owner, "PrivateDataUnionRegistry", []);
  const salt = ethers.keccak256(ethers.toUtf8Bytes("private:retail-media-1"));
  const unionId = await registry.call("predictUnionId", unionAdmin.address, salt);
  const policyHash = ethers.keccak256(ethers.toUtf8Bytes("policy:us-ccpa-soc2-v1"));

  // EOA splitter rejected (H-5)
  await expectRevert(
    registry.tx(unionAdmin, "registerPrivateUnion", [salt, memberA.address, policyHash, true, true]),
    "InvalidSplitter",
    registry.iface
  );

  await registry.tx(unionAdmin, "registerPrivateUnion", [salt, splitterAddr, policyHash, true, true]);
  assert.strictEqual(await registry.call("canContribute", unionId, unionAdmin.address), true);
  assert.strictEqual(await registry.call("canQuery", unionId, outsider.address), false);
  assert.strictEqual(await registry.call("canContribute", unionId, memberA.address), false);

  // Outsider cannot modify allowlist
  await expectRevert(
    registry.tx(outsider, "setBuyer", [unionId, outsider.address, true]),
    "NotUnionAdmin",
    registry.iface
  );

  // Admin creates single-use recipient-bound member invite (H-4, M-3)
  const inviteCode = "ftdp_inv_enterprise_2026";
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const inviteHash = ethers.keccak256(
    coder.encode(["bytes32", "address", "string"], [unionId, memberA.address, inviteCode])
  );
  const expiresAt = env.getTimestamp() + 3600n;
  await registry.tx(unionAdmin, "createInvite", [unionId, inviteHash, 1n, expiresAt]);
  await expectRevert(
    registry.tx(unionAdmin, "createInvite", [unionId, inviteHash, 1n, expiresAt]),
    "InviteAlreadyExists",
    registry.iface
  );

  // Front-runner cannot steal memberA's invite
  await expectRevert(
    registry.tx(outsider, "acceptInvite", [unionId, inviteCode]),
    "InviteNotFound",
    registry.iface
  );

  await registry.tx(memberA, "acceptInvite", [unionId, inviteCode]);
  assert.strictEqual(await registry.call("canContribute", unionId, memberA.address), true);
  assert.strictEqual(await registry.call("canQuery", unionId, memberA.address), false);

  // Invite replay must revert
  await expectRevert(
    registry.tx(memberA, "acceptInvite", [unionId, inviteCode]),
    "InviteAlreadyUsed",
    registry.iface
  );

  // Revoke unused invite (M-3)
  const revCode = "ftdp_inv_revoked";
  const revHash = ethers.keccak256(
    coder.encode(["bytes32", "address", "string"], [unionId, outsider.address, revCode])
  );
  await registry.tx(unionAdmin, "createInvite", [unionId, revHash, 2n, expiresAt]);
  await registry.tx(unionAdmin, "revokeInvite", [unionId, revHash]);
  await expectRevert(
    registry.tx(outsider, "acceptInvite", [unionId, revCode]),
    "InviteAlreadyUsed",
    registry.iface
  );

  // Batch buyer allowlist + pause switch blocks everyone immediately
  await registry.tx(unionAdmin, "setBuyersBatch", [unionId, [buyerA.address], true]);
  assert.strictEqual(await registry.call("canQuery", unionId, buyerA.address), true);
  await registry.tx(unionAdmin, "setPaused", [unionId, true]);
  assert.strictEqual(await registry.call("canQuery", unionId, buyerA.address), false);
  assert.strictEqual(await registry.call("canContribute", unionId, memberA.address), false);
  await registry.tx(unionAdmin, "setPaused", [unionId, false]);
  assert.strictEqual(await registry.call("canQuery", unionId, buyerA.address), true);

  // 2-step admin transfer clears previous admin flags (L-15)
  await registry.tx(unionAdmin, "transferUnionAdmin", [unionId, newAdmin.address]);
  await expectRevert(registry.tx(outsider, "acceptUnionAdmin", [unionId]), "NotPendingUnionAdmin", registry.iface);
  await registry.tx(newAdmin, "acceptUnionAdmin", [unionId]);
  assert.strictEqual(await registry.call("approvedMembers", unionId, unionAdmin.address), false);
  assert.strictEqual(await registry.call("approvedBuyers", unionId, unionAdmin.address), false);
  await expectRevert(registry.tx(unionAdmin, "setPaused", [unionId, true]), "NotUnionAdmin", registry.iface);

  // PrivateDataUnionRegistry: invite expiry boundary uses >= (matches off-chain & createInvite)
  const invExpiry = env.getTimestamp() + 20n;
  const invCode = "ftdp_inv_boundary_1";
  const invHash = ethers.keccak256(
    coder.encode(["bytes32", "address", "string"], [unionId, outsider.address, invCode])
  );
  await registry.tx(newAdmin, "createInvite", [unionId, invHash, 2n, invExpiry]);
  await registry.tx(newAdmin, "setPaused", [unionId, false]);
  await registry.tx(newAdmin, "setPaused", [unionId, false]);
  await expectRevert(registry.tx(outsider, "acceptInvite", [unionId, invCode]), "InviteExpired", registry.iface);
});

test("DataCleanRoomEscrow: worker-only attestation, snapshotted k-floor, DP budget, deadline & 2-step admin", async () => {
  const env = await createTestEnv(8);
  const [owner, roomAdmin, partnerA, partnerB, analyst, outsider, worker] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const fot = await env.deploy(owner, "MockFeeOnTransferERC20", ["Tax Token", "TAX", 6]);
  const tokens = [ethers.ZeroAddress, usdc.address];
  await usdc.tx(owner, "mint", [analyst.address, ethers.parseUnits("50000", 6)]);
  await fot.tx(owner, "mint", [analyst.address, ethers.parseUnits("50000", 6)]);

  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await factory.tx(roomAdmin, "createAdminDataUnion", [
    "clean-room-pool-1",
    "Retail Attribution Clean Room Pool",
    roomAdmin.address,
    tokens,
    ethers.ZeroAddress,
    0n,
  ]);
  const splitterAddr = await factory.call("allUnions", 0);
  const splitter = env.bind(splitterAddr, "FtdpAdminSplitter");
  await splitter.tx(roomAdmin, "setSharesMulti", [[
    { shareholder: partnerA.address, shares: 600n },
    { shareholder: partnerB.address, shares: 400n },
  ]]);

  const escrow = await env.deploy(owner, "DataCleanRoomEscrow", [owner.address]);
  await escrow.tx(owner, "setAuthorizedWorker", [worker.address, true]);

  const salt = ethers.keccak256(ethers.toUtf8Bytes("room:retail-media-q4"));
  const roomId = await escrow.call("predictRoomId", roomAdmin.address, salt);
  const algoApproved = ethers.keccak256(ethers.toUtf8Bytes("algo:audience_overlap:v1"));
  const algoBlocked = ethers.keccak256(ethers.toUtf8Bytes("algo:raw_row_dump:v1"));
  const policyHash = ethers.keccak256(ethers.toUtf8Bytes("policy:k50-dp-0.5"));

  // Below MIN_ALLOWED_COHORT (10) reverts
  await expectRevert(
    escrow.tx(roomAdmin, "createCleanRoom", [salt, splitterAddr, usdc.address, 5n, 50000n, policyHash]),
    "CohortBelowMinimum",
    escrow.iface
  );
  // EOA beneficiary rejected (H-5)
  await expectRevert(
    escrow.tx(roomAdmin, "createCleanRoom", [salt, partnerA.address, usdc.address, 50n, 50000n, policyHash]),
    "InvalidSplitter",
    escrow.iface
  );

  await escrow.tx(roomAdmin, "createCleanRoom", [salt, splitterAddr, usdc.address, 50n, 50000n, policyHash]);
  // Invalid role mask rejected (L-16)
  await expectRevert(
    escrow.tx(roomAdmin, "setParticipant", [roomId, analyst.address, 8n]),
    "InvalidRoleMask",
    escrow.iface
  );
  await escrow.tx(roomAdmin, "setParticipant", [roomId, analyst.address, 2n]); // ROLE_ANALYST
  await escrow.tx(roomAdmin, "setApprovedAlgorithm", [roomId, algoApproved, true]);

  const fee = ethers.parseUnits("2500", 6);
  const paramsHash = ethers.keccak256(ethers.toUtf8Bytes("params:q4-run"));
  const deadline = env.getTimestamp() + 3600n;
  await usdc.tx(analyst, "approve", [escrow.address, ethers.parseUnits("10000", 6)]);

  // Outsider without ROLE_ANALYST reverts
  await expectRevert(
    escrow.tx(outsider, "submitRoomJob", [roomId, algoApproved, paramsHash, fee, deadline]),
    "Unauthorized",
    escrow.iface
  );

  // Unapproved algorithm reverts
  await expectRevert(
    escrow.tx(analyst, "submitRoomJob", [roomId, algoBlocked, paramsHash, fee, deadline]),
    "AlgorithmNotApproved",
    escrow.iface
  );

  // Valid job submission
  await escrow.tx(analyst, "submitRoomJob", [roomId, algoApproved, paramsHash, fee, deadline]);
  // Lowering room minCohortSize cannot weaken open job (M-4)
  await escrow.tx(roomAdmin, "updateMinCohortSize", [roomId, 10n]);

  const resultCidHash = ethers.keccak256(ethers.toUtf8Bytes("result:overlap-ok"));
  const attestationHash = ethers.keccak256(ethers.toUtf8Bytes("attest:tee-zero-pii"));

  // Room admin bypass blocked, zero attestation blocked (H-3)
  await expectRevert(
    escrow.tx(roomAdmin, "completeRoomJob", [1n, resultCidHash, attestationHash, 142n, 10000n]),
    "Unauthorized",
    escrow.iface
  );
  await expectRevert(
    escrow.tx(worker, "completeRoomJob", [1n, resultCidHash, ethers.ZeroHash, 142n, 10000n]),
    "InvalidParams",
    escrow.iface
  );

  // k-anonymity enforcement against snapshotted minCohortSize 50 MUST revert
  await expectRevert(
    escrow.tx(worker, "completeRoomJob", [1n, resultCidHash, attestationHash, 25n, 10000n]),
    "CohortTooSmall",
    escrow.iface
  );

  // DP budget ceiling enforcement (M-5)
  await expectRevert(
    escrow.tx(worker, "completeRoomJob", [1n, resultCidHash, attestationHash, 142n, 60000n]),
    "EpsilonBudgetExceeded",
    escrow.iface
  );

  // Valid completion (cohortSize 142 >= 50) pays splitter 2,500 USDC -> 1,500 / 1,000 split
  await escrow.tx(worker, "completeRoomJob", [1n, resultCidHash, attestationHash, 142n, 10000n]);
  await splitter.tx(partnerA, "withdrawAll", [partnerA.address, usdc.address]);
  await splitter.tx(partnerB, "withdrawAll", [partnerB.address, usdc.address]);
  assert.strictEqual(await usdc.call("balanceOf", partnerA.address), ethers.parseUnits("1500", 6));
  assert.strictEqual(await usdc.call("balanceOf", partnerB.address), ethers.parseUnits("1000", 6));

  // Fee-on-transfer room rejects taxed ERC-20 token
  const fotSalt = ethers.keccak256(ethers.toUtf8Bytes("room:fot-test"));
  const fotRoomId = await escrow.call("predictRoomId", roomAdmin.address, fotSalt);
  await escrow.tx(roomAdmin, "createCleanRoom", [fotSalt, splitterAddr, fot.address, 10n, 0n, policyHash]);
  await escrow.tx(roomAdmin, "setParticipant", [fotRoomId, analyst.address, 2n]);
  await escrow.tx(roomAdmin, "setApprovedAlgorithm", [fotRoomId, algoApproved, true]);
  await fot.tx(analyst, "approve", [escrow.address, fee]);
  await expectRevert(
    escrow.tx(analyst, "submitRoomJob", [fotRoomId, algoApproved, paramsHash, fee, deadline]),
    "FeeOnTransferNotSupported",
    escrow.iface
  );

  // Expired job refund returns USDC to analyst and completion after deadline reverts (M-4)
  const shortDeadline = env.getTimestamp() + 15n;
  await escrow.tx(analyst, "submitRoomJob", [roomId, algoApproved, paramsHash, fee, shortDeadline]);
  const balBefore = await usdc.call("balanceOf", analyst.address);
  await usdc.tx(analyst, "approve", [escrow.address, 0n]);
  await escrow.tx(analyst, "refundExpiredRoomJob", [2n]);
  assert.strictEqual(await usdc.call("balanceOf", analyst.address), balBefore + fee);

  // 2-step room admin transfer clears previous admin roles (L-16)
  await escrow.tx(roomAdmin, "transferRoomAdmin", [roomId, partnerA.address]);
  await expectRevert(escrow.tx(outsider, "acceptRoomAdmin", [roomId]), "NotPendingRoomAdmin", escrow.iface);
  await escrow.tx(partnerA, "acceptRoomAdmin", [roomId]);
  assert.strictEqual(await escrow.call("participantRoles", roomId, roomAdmin.address), 0n);
  assert.strictEqual(await escrow.call("participantRoles", roomId, partnerA.address), 7n);

  // RoomJobCompleted emits epsilonUsedBps & epsilonSpentBps (LOW #5)
  const completedEvt = escrow.iface.getEvent("RoomJobCompleted");
  assert.ok(completedEvt.inputs.some((i) => i.name === "epsilonUsedBps"));
  assert.ok(completedEvt.inputs.some((i) => i.name === "epsilonSpentBps"));
});

test("Sprint 1B regressions: ComputeToDataEscrow worker-only/deadline/zero-attestation & DataUnionFactory 33-token cap", async () => {
  const env = await createTestEnv(5);
  const [owner, grantorAdmin, buyerAdmin, worker] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  // DataUnionFactory rejects > 32 default tracked tokens
  const tooMany = Array.from({ length: 33 }, (_, i) =>
    ethers.getAddress(`0x${(i + 1).toString(16).padStart(40, "0")}`)
  );
  await expectRevert(factory.tx(owner, "setDefaultTrackedTokens", [tooMany]), "TooManyTokens", factory.iface);

  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const escrow = await env.deploy(owner, "ComputeToDataEscrow", [clientConfig.address, accessPermissions.address, owner.address]);

  const grantorDep = ethers.keccak256(ethers.toUtf8Bytes("dep:s1b-g"));
  const buyerDep = ethers.keccak256(ethers.toUtf8Bytes("dep:s1b-b"));
  const dataId = ethers.keccak256(ethers.toUtf8Bytes("data:s1b"));
  const algoHash = ethers.keccak256(ethers.toUtf8Bytes("algo:s1b"));
  await clientConfig.tx(grantorAdmin, "registerDeployment", [grantorDep, grantorAdmin.address, 0n]);
  await clientConfig.tx(buyerAdmin, "registerDeployment", [buyerDep, buyerAdmin.address, 0n]);
  await accessPermissions.tx(grantorAdmin, "setPermissions", [grantorDep, buyerDep, dataId, 0n, 4n, env.getTimestamp() + 7200n]);
  await factory.tx(grantorAdmin, "createAdminDataUnion", ["s1b-u", "S1B Union", grantorAdmin.address, tokens, ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  await escrow.tx(grantorAdmin, "setDeploymentBeneficiary", [grantorDep, unionAddr]);
  await escrow.tx(owner, "setAuthorizedWorker", [worker.address, true]);

  const fee = ethers.parseUnits("100", 6);
  await usdc.tx(owner, "mint", [buyerAdmin.address, fee * 2n]);
  await usdc.tx(buyerAdmin, "approve", [escrow.address, fee * 2n]);
  const cid = ethers.keccak256(ethers.toUtf8Bytes("cid:s1b"));
  const att = ethers.keccak256(ethers.toUtf8Bytes("att:s1b"));

  await escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 3600n]);
  // Zero attestationHash reverts
  await expectRevert(escrow.tx(worker, "completeJob", [1n, cid, ethers.ZeroHash]), "InvalidParams", escrow.iface);
  // Owner & grantorAdmin cannot bypass authorizedWorkers
  await expectRevert(escrow.tx(owner, "completeJob", [1n, cid, att]), "Unauthorized", escrow.iface);
  await expectRevert(escrow.tx(grantorAdmin, "completeJob", [1n, cid, att]), "Unauthorized", escrow.iface);
  await escrow.tx(worker, "completeJob", [1n, cid, att]);

  // Expired job reverts JobExpired
  await escrow.tx(buyerAdmin, "submitJob", [grantorDep, dataId, algoHash, usdc.address, fee, unionAddr, env.getTimestamp() + 15n]);
  await usdc.tx(buyerAdmin, "approve", [escrow.address, 0n]);
  await usdc.tx(buyerAdmin, "approve", [escrow.address, 0n]);
  await expectRevert(escrow.tx(worker, "completeJob", [2n, cid, att]), "JobExpired", escrow.iface);
});

test("Audit Dec-24 (M1/M2/M5/M6/L4/L5/L6/L7/L8): salt-bound registration, role checks, FoT, pull-refunds, revocation, ERC-1271, cooldown & governor bounds", async () => {
  const env = await createTestEnv(10);
  const [owner, grantorAdmin, buyerAdmin, worker, writerKey, expiredKey, otherUser, analyst] = env.wallets;

  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const fot = await env.deploy(owner, "MockFeeOnTransferERC20", ["Tax Token", "TAX", 6]);
  const ftd = await env.deploy(owner, "FtdToken", [owner.address, buyerAdmin.address, ethers.parseEther("10000"), ethers.parseEther("100000")]);
  await usdc.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);
  await usdc.tx(owner, "mint", [otherUser.address, ethers.parseUnits("10000", 6)]);
  await fot.tx(owner, "mint", [buyerAdmin.address, ethers.parseUnits("10000", 6)]);

  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const market = await env.deploy(owner, "Market", [clientConfig.address, accessPermissions.address]);
  await accessPermissions.tx(owner, "setAuthorizedMarket", [market.address, true]);
  const c2d = await env.deploy(owner, "ComputeToDataEscrow", [clientConfig.address, accessPermissions.address, owner.address]);
  await c2d.tx(owner, "setAuthorizedWorker", [worker.address, true]);
  const dcr = await env.deploy(owner, "DataCleanRoomEscrow", [owner.address]);
  await dcr.tx(owner, "setAuthorizedWorker", [worker.address, true]);
  const registry = await env.deploy(owner, "PrivateDataUnionRegistry", []);

  // M1: Expired registerDeployment reverts InvalidExpiry; registerDeploymentWithSalt binds msg.sender
  const salt = ethers.keccak256(ethers.toUtf8Bytes("org:salt-1"));
  const badDep = ethers.keccak256(ethers.toUtf8Bytes("dep:expired"));
  await expectRevert(
    clientConfig.tx(buyerAdmin, "registerDeployment", [badDep, buyerAdmin.address, env.getTimestamp() - 1n]),
    "InvalidExpiry",
    clientConfig.iface
  );
  const predictedGrantorDep = await clientConfig.call("predictDeploymentId", grantorAdmin.address, salt);
  const predictedBuyerDep = await clientConfig.call("predictDeploymentId", buyerAdmin.address, salt);
  assert.notStrictEqual(predictedGrantorDep, predictedBuyerDep);
  await clientConfig.tx(grantorAdmin, "registerDeploymentWithSalt", [salt, grantorAdmin.address, 0n]);
  await clientConfig.tx(buyerAdmin, "registerDeploymentWithSalt", [salt, buyerAdmin.address, 0n]);
  assert.strictEqual(await clientConfig.call("deploymentExists", predictedGrantorDep), true);
  assert.strictEqual(await clientConfig.call("deploymentExists", predictedBuyerDep), true);

  // L7: ClientConfigManager.setKeyMetaBytes supports ERC-1271 smart-contract wallet admins
  const smartWallet = await env.deploy(owner, "MockERC1271Wallet", [otherUser.address]);
  const swSalt = ethers.keccak256(ethers.toUtf8Bytes("org:sw"));
  const swDep = await clientConfig.call("predictDeploymentId", owner.address, swSalt);
  await clientConfig.tx(owner, "registerDeploymentWithSalt", [swSalt, smartWallet.address, 0n]);
  const roleRead = await clientConfig.call("ROLE_READ");
  const roleWrite = await clientConfig.call("ROLE_WRITE");
  const swSig = ethers.AbiCoder.defaultAbiCoder().encode(["address"], [otherUser.address]);
  await clientConfig.tx(otherUser, "setKeyMetaBytes", [
    swDep,
    smartWallet.address,
    writerKey.address,
    roleWrite,
    0n,
    env.getTimestamp() + 3600n,
    swSig,
  ]);
  assert.strictEqual(await clientConfig.call("hasRole", swDep, writerKey.address, roleWrite), true);

  // M2: ComputeToDataEscrow.submitJob enforces key expiry & grant.readRoles
  const dataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:m2-check"));
  const algoHash = ethers.keccak256(ethers.toUtf8Bytes("algo:m2-check"));
  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);
  await factory.tx(grantorAdmin, "createAdminDataUnion", ["dec24-u", "Dec24 Union", grantorAdmin.address, tokens, ethers.ZeroAddress, 0n]);
  const unionAddr = await factory.call("allUnions", 0);
  await c2d.tx(grantorAdmin, "setDeploymentBeneficiary", [predictedGrantorDep, unionAddr]);
  await accessPermissions.tx(grantorAdmin, "setPermissions", [predictedGrantorDep, predictedBuyerDep, dataId, 0n, roleRead, env.getTimestamp() + 7200n]);

  // Write-only key (lacks ROLE_READ) and expired key MUST revert Unauthorized
  await clientConfig.tx(buyerAdmin, "setKey", [predictedBuyerDep, expiredKey.address, roleRead, env.getTimestamp() + 1n]);
  await clientConfig.tx(buyerAdmin, "setKey", [predictedBuyerDep, otherUser.address, roleWrite, 0n]);
  await usdc.tx(otherUser, "approve", [c2d.address, ethers.parseUnits("100", 6)]);
  await expectRevert(
    c2d.tx(otherUser, "submitJob", [predictedGrantorDep, dataId, algoHash, usdc.address, ethers.parseUnits("100", 6), unionAddr, env.getTimestamp() + 3600n]),
    "Unauthorized",
    c2d.iface
  );
  await expectRevert(
    c2d.tx(expiredKey, "submitJob", [predictedGrantorDep, dataId, algoHash, usdc.address, ethers.parseUnits("100", 6), unionAddr, env.getTimestamp() + 3600n]),
    "Unauthorized",
    c2d.iface
  );

  // L6: AccessPermissions explicit revocation (expires = 0) blocks wildcard fallback
  await accessPermissions.tx(grantorAdmin, "setPermissions", [predictedGrantorDep, predictedBuyerDep, ethers.ZeroHash, 0n, roleRead, env.getTimestamp() + 7200n]);
  assert.strictEqual(await accessPermissions.call("canRead", buyerAdmin.address, predictedGrantorDep, ethers.ZeroHash, dataId, 0n, []), true);
  await accessPermissions.tx(grantorAdmin, "setPermissions", [predictedGrantorDep, predictedBuyerDep, dataId, 0n, roleRead, 0n]);
  assert.strictEqual(await accessPermissions.call("canRead", buyerAdmin.address, predictedGrantorDep, ethers.ZeroHash, dataId, 0n, []), false);

  // Market addOffer rejects self-beneficiary (address(market))
  await expectRevert(
    market.tx(grantorAdmin, "addOffer", [predictedGrantorDep, dataId, usdc.address, 1n, 10n, 100n, market.address, 0n, roleRead]),
    "InvalidAddress",
    market.iface
  );
  // M5 + L4: Market maxDuration cap on extension and FoT ERC-20 rejection
  await market.tx(grantorAdmin, "addOffer", [predictedGrantorDep, dataId, usdc.address, 1n, 10n, 100n, unionAddr, 0n, roleRead]);
  await market.tx(grantorAdmin, "addOffer", [predictedGrantorDep, dataId, fot.address, 1n, 10n, 100n, unionAddr, 0n, roleRead]);
  await usdc.tx(buyerAdmin, "approve", [market.address, ethers.parseUnits("1000", 6)]);
  await fot.tx(buyerAdmin, "approve", [market.address, ethers.parseUnits("1000", 6)]);
  await expectRevert(
    market.tx(buyerAdmin, "purchase", [[2n], predictedBuyerDep, 50n]),
    "FeeOnTransferNotSupported",
    market.iface
  );
  await accessPermissions.tx(grantorAdmin, "setPermissions", [predictedGrantorDep, predictedBuyerDep, dataId, 0n, roleRead, 1n]);
  await expectRevert(
    market.tx(buyerAdmin, "purchase", [[1n, 1n], predictedBuyerDep, 60n]),
    "InvalidDuration",
    market.iface
  );

  // L5: Pull-refund fallback for reverting ETH contract buyer in ComputeToDataEscrow
  const revBuyer = await env.deploy(owner, "RevertingEthBuyer", []);
  const revSalt = ethers.keccak256(ethers.toUtf8Bytes("org:rev-buyer"));
  const revDep = await clientConfig.call("predictDeploymentId", owner.address, revSalt);
  await clientConfig.tx(owner, "registerDeploymentWithSalt", [revSalt, revBuyer.address, 0n]);
  await accessPermissions.tx(grantorAdmin, "setPermissions", [predictedGrantorDep, revDep, dataId, 0n, roleRead, env.getTimestamp() + 7200n]);
  const ethAmt = ethers.parseEther("0.5");
  const submitData = c2d.iface.encodeFunctionData("submitJob", [
    predictedGrantorDep, dataId, algoHash, ethers.ZeroAddress, ethAmt, unionAddr, env.getTimestamp() + 15n,
  ]);
  await revBuyer.tx(owner, "callTarget", [c2d.address, submitData], ethAmt);
  await usdc.tx(owner, "approve", [c2d.address, 0n]); // advance block timestamp past +15s deadline
  await usdc.tx(owner, "approve", [c2d.address, 0n]);
  await c2d.tx(owner, "refundExpiredJob", [1n]);
  assert.strictEqual(await c2d.call("pendingNativeRefunds", revBuyer.address), ethAmt);
  const claimBalBefore = await env.getBalance(analyst.address);
  const claimData = c2d.iface.encodeFunctionData("claimRefundTo", [analyst.address]);
  await revBuyer.tx(owner, "callTarget", [c2d.address, claimData]);
  assert.strictEqual(await env.getBalance(analyst.address), claimBalBefore + ethAmt);
  assert.strictEqual(await c2d.call("pendingNativeRefunds", revBuyer.address), 0n);

  // L5 + L7 on DataCleanRoomEscrow: createCleanRoomWithDP rejects 0, room.active re-checked on completion, cancelRoomAdminTransfer, pull-refund
  const dcrSalt = ethers.keccak256(ethers.toUtf8Bytes("dcr:dec24"));
  await expectRevert(
    dcr.tx(grantorAdmin, "createCleanRoomWithDP", [dcrSalt, unionAddr, ethers.ZeroAddress, 10n, 0n, ethers.keccak256(ethers.toUtf8Bytes("p"))]),
    "InvalidParams",
    dcr.iface
  );
  const roomId = await dcr.call("predictRoomId", grantorAdmin.address, dcrSalt);
  await dcr.tx(grantorAdmin, "createCleanRoomWithDP", [dcrSalt, unionAddr, ethers.ZeroAddress, 10n, 50000n, ethers.keccak256(ethers.toUtf8Bytes("p"))]);
  await dcr.tx(grantorAdmin, "setApprovedAlgorithm", [roomId, algoHash, true]);
  await dcr.tx(grantorAdmin, "setParticipant", [roomId, revBuyer.address, 2n]);
  const dcrSubmitData = dcr.iface.encodeFunctionData("submitRoomJob", [roomId, algoHash, algoHash, ethAmt, env.getTimestamp() + 3600n]);
  await revBuyer.tx(owner, "callTarget", [dcr.address, dcrSubmitData], ethAmt);
  await dcr.tx(grantorAdmin, "setRoomActive", [roomId, false]);
  await expectRevert(
    dcr.tx(worker, "completeRoomJob", [1n, algoHash, algoHash, 20n, 1000n]),
    "RoomInactive",
    dcr.iface
  );
  await dcr.tx(grantorAdmin, "setRoomActive", [roomId, true]);
  const dcrShortData = dcr.iface.encodeFunctionData("submitRoomJob", [roomId, algoHash, algoHash, ethAmt, env.getTimestamp() + 15n]);
  await revBuyer.tx(owner, "callTarget", [dcr.address, dcrShortData], ethAmt);
  await usdc.tx(owner, "approve", [dcr.address, 0n]);
  await usdc.tx(owner, "approve", [dcr.address, 0n]);
  await dcr.tx(owner, "refundExpiredRoomJob", [2n]);
  assert.strictEqual(await dcr.call("pendingNativeRefunds", revBuyer.address), ethAmt);
  const dcrClaimData = dcr.iface.encodeFunctionData("claimRefundTo", [analyst.address]);
  await revBuyer.tx(owner, "callTarget", [dcr.address, dcrClaimData]);
  assert.strictEqual(await dcr.call("pendingNativeRefunds", revBuyer.address), 0n);

  await dcr.tx(grantorAdmin, "transferRoomAdmin", [roomId, otherUser.address]);
  await dcr.tx(grantorAdmin, "cancelRoomAdminTransfer", [roomId]);
  await expectRevert(dcr.tx(otherUser, "acceptRoomAdmin", [roomId]), "NotPendingRoomAdmin", dcr.iface);

  // L7 on PrivateDataUnionRegistry: cancelUnionAdminTransfer
  const privSalt = ethers.keccak256(ethers.toUtf8Bytes("priv:dec24"));
  const privId = await registry.call("predictUnionId", grantorAdmin.address, privSalt);
  await registry.tx(grantorAdmin, "registerPrivateUnion", [privSalt, unionAddr, algoHash, true, true]);
  await registry.tx(grantorAdmin, "transferUnionAdmin", [privId, otherUser.address]);
  await registry.tx(grantorAdmin, "cancelUnionAdminTransfer", [privId]);
  await expectRevert(registry.tx(otherUser, "acceptUnionAdmin", [privId]), "NotPendingUnionAdmin", registry.iface);

  // M6: FtdAccessStaking MAX_UNSTAKE_COOLDOWN & FoT check
  await expectRevert(
    env.deploy(owner, "FtdAccessStaking", [ftd.address, owner.address, 1n, 2n, 31n * 86400n]),
    "CooldownTooLong"
  );
  const fotStaking = await env.deploy(owner, "FtdAccessStaking", [fot.address, owner.address, 1n, 2n, 86400n]);
  await expectRevert(
    fotStaking.tx(owner, "setThresholds", [1n, 2n, 31n * 86400n]),
    "CooldownTooLong",
    fotStaking.iface
  );
  await fot.tx(buyerAdmin, "approve", [fotStaking.address, ethers.parseUnits("100", 6)]);
  await expectRevert(
    fotStaking.tx(buyerAdmin, "stake", [ethers.parseUnits("100", 6)]),
    "FeeOnTransferNotSupported",
    fotStaking.iface
  );

  // L8: DataUnionGovernor constructor bounds
  await expectRevert(env.deploy(owner, "DataUnionGovernor", ["Bad", ftd.address, 0n, 5n, 0n, 10n]), "InvalidGovernanceParam");
  await expectRevert(env.deploy(owner, "DataUnionGovernor", ["Bad", ftd.address, 1n, 0n, 0n, 10n]), "InvalidGovernanceParam");
  await expectRevert(env.deploy(owner, "DataUnionGovernor", ["Bad", ftd.address, 1n, 5n, 0n, 0n]), "InvalidGovernanceParam");
  await expectRevert(env.deploy(owner, "DataUnionGovernor", ["Bad", ftd.address, 1n, 5n, 0n, 101n]), "InvalidGovernanceParam");
});

test("RiscZeroUnionSettlement: zero-PII proof verification, chunked Merkle share updates, replay guard & irreversible ZK lock", async () => {
  const env = await createTestEnv();
  const [owner, admin, anyone, pub1, pub2, pub3] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("10000", 6)]);

  const factory = await env.deployDataUnionFactory(owner, [usdc.address], owner.address);
  await factory.tx(owner, "createAdminDataUnion", ["zk-news", "ZK News Union", admin.address, [usdc.address], ethers.ZeroAddress, 0n]);
  const splitterAddr = await factory.call("allUnions", 0);
  const splitter = env.bind(splitterAddr, "FtdpAdminSplitter");

  const validSeal = ethers.toUtf8Bytes("valid-risc0-groth16-seal-v1");
  const badSeal = ethers.toUtf8Bytes("tampered-seal");
  const mockVerifier = await env.deploy(owner, "MockRiscZeroVerifier", [ethers.keccak256(validSeal)]);
  const imageId = ethers.keccak256(ethers.toUtf8Bytes("ftdp-union-guest-image-v1"));

  const settlement = await env.deploy(owner, "RiscZeroUnionSettlement", [
    "du_topnews_crypto_pulse",
    splitterAddr,
    mockVerifier.address,
    imageId,
    owner.address,
  ]);

  const abiCoder = ethers.AbiCoder.defaultAbiCoder();
  const journalType = "tuple(string unionId, uint64 epochId, bytes32 consentRoot, bytes32 shareWeightsRoot, bytes32 revocationRoot, uint64 totalShareUnits, uint64 contributorCount, uint32 piiFields, bytes32 chunksRoot)";
  const encodeJournal = (obj) => {
    const bytes = abiCoder.encode([journalType], [obj]);
    return { bytes, digest: ethers.sha256(bytes) };
  };
  const sortPairHash = (a, b) =>
    BigInt(a) <= BigInt(b)
      ? ethers.solidityPackedKeccak256(["bytes32", "bytes32"], [a, b])
      : ethers.solidityPackedKeccak256(["bytes32", "bytes32"], [b, a]);

  const chunk0 = [
    { shareholder: pub1.address, shares: 500n },
    { shareholder: pub2.address, shares: 300n },
  ];
  const chunk1 = [{ shareholder: pub3.address, shares: 200n }];
  const leafTag = ethers.encodeBytes32String("FTDP_SETTLEMENT_CHUNK_V1");
  const leafType = "tuple(address shareholder, uint256 shares)[]";
  const leaf0 = ethers.keccak256(abiCoder.encode(["bytes32", "uint64", "uint256", leafType], [leafTag, 20261224n, 0n, chunk0]));
  const leaf1 = ethers.keccak256(abiCoder.encode(["bytes32", "uint64", "uint256", leafType], [leafTag, 20261224n, 1n, chunk1]));
  const chunksRoot = sortPairHash(leaf0, leaf1);

  const baseJournal = {
    unionId: "du_topnews_crypto_pulse",
    epochId: 20261224n,
    consentRoot: ethers.keccak256(ethers.toUtf8Bytes("consent-root-1")),
    shareWeightsRoot: ethers.keccak256(ethers.toUtf8Bytes("shares-root-1")),
    revocationRoot: ethers.keccak256(ethers.toUtf8Bytes("rev-root-1")),
    totalShareUnits: 1000n,
    contributorCount: 3n,
    piiFields: 0,
    chunksRoot,
  };

  // Transfer splitter ownership to the ZK settlement adapter (2-step)
  await splitter.tx(admin, "transferOwnership", [settlement.address]);
  await expectRevert(settlement.tx(owner, "setZkEnforced", [true]), "SplitterNotOwnedByAdapter", settlement.iface);
  await settlement.tx(owner, "acceptSplitterOwnership", []);
  assert.strictEqual(await splitter.call("owner"), settlement.address);

  // Reject bad digest, invalid seal, wrong unionId, and piiFields != 0
  const jValid = encodeJournal(baseJournal);
  await expectRevert(settlement.tx(anyone, "submitProvenEpoch", [validSeal, ethers.ZeroHash, jValid.bytes]), "InvalidJournalDigest", settlement.iface);
  await expectRevert(settlement.tx(anyone, "submitProvenEpoch", [badSeal, jValid.digest, jValid.bytes]), "InvalidProof", mockVerifier.iface);

  const jWrongUnion = encodeJournal({ ...baseJournal, unionId: "wrong-union" });
  await expectRevert(settlement.tx(anyone, "submitProvenEpoch", [validSeal, jWrongUnion.digest, jWrongUnion.bytes]), "UnionIdMismatch", settlement.iface);

  const jPii = encodeJournal({ ...baseJournal, piiFields: 1 });
  await expectRevert(settlement.tx(anyone, "submitProvenEpoch", [validSeal, jPii.digest, jPii.bytes]), "PiiForbidden", settlement.iface);

  // Permissionlessly submit valid epoch proof
  await settlement.tx(anyone, "submitProvenEpoch", [validSeal, jValid.digest, jValid.bytes]);
  assert.strictEqual(await settlement.call("lastProvenEpoch"), 20261224n);

  // Stale/equal epoch rejected
  await expectRevert(settlement.tx(anyone, "submitProvenEpoch", [validSeal, jValid.digest, jValid.bytes]), "StaleEpoch", settlement.iface);

  // Tampered chunk update fails Merkle verification
  const tamperedChunk0 = [
    { shareholder: pub1.address, shares: 999n },
    { shareholder: pub2.address, shares: 1n },
  ];
  await expectRevert(settlement.tx(anyone, "applyProvenSharesChunk", [20261224n, 0n, tamperedChunk0, [leaf1]]), "InvalidChunkProof", settlement.iface);

  // Apply chunk 0 of epoch 20261224 permissionlessly + enforce replay guard (withhold chunk 1 for stale-epoch test)
  await settlement.tx(anyone, "applyProvenSharesChunk", [20261224n, 0n, chunk0, [leaf1]]);
  await expectRevert(settlement.tx(anyone, "applyProvenSharesChunk", [20261224n, 0n, chunk0, [leaf1]]), "ChunkAlreadyApplied", settlement.iface);

  // Submit newer epoch 20261225 -> replaying withheld chunk 1 from stale epoch 20261224 MUST revert StaleEpoch
  const epoch2Chunk0 = [
    { shareholder: pub1.address, shares: 500n },
    { shareholder: pub2.address, shares: 300n },
  ];
  const epoch2Chunk1 = [{ shareholder: pub3.address, shares: 200n }];
  const e2Leaf0 = ethers.keccak256(abiCoder.encode(["bytes32", "uint64", "uint256", leafType], [leafTag, 20261225n, 0n, epoch2Chunk0]));
  const e2Leaf1 = ethers.keccak256(abiCoder.encode(["bytes32", "uint64", "uint256", leafType], [leafTag, 20261225n, 1n, epoch2Chunk1]));
  const e2ChunksRoot = sortPairHash(e2Leaf0, e2Leaf1);
  const jEpoch2 = encodeJournal({
    ...baseJournal,
    epochId: 20261225n,
    consentRoot: ethers.keccak256(ethers.toUtf8Bytes("consent-root-2")),
    shareWeightsRoot: ethers.keccak256(ethers.toUtf8Bytes("shares-root-2")),
    revocationRoot: ethers.keccak256(ethers.toUtf8Bytes("rev-root-2")),
    chunksRoot: e2ChunksRoot,
  });
  await settlement.tx(anyone, "submitProvenEpoch", [validSeal, jEpoch2.digest, jEpoch2.bytes]);
  assert.strictEqual(await settlement.call("lastProvenEpoch"), 20261225n);
  await expectRevert(
    settlement.tx(anyone, "applyProvenSharesChunk", [20261224n, 1n, chunk1, [leaf0]]),
    "StaleEpoch",
    settlement.iface
  );

  // Apply both proven chunks of latest epoch 20261225 permissionlessly
  await settlement.tx(anyone, "applyProvenSharesChunk", [20261225n, 0n, epoch2Chunk0, [e2Leaf1]]);
  await settlement.tx(anyone, "applyProvenSharesChunk", [20261225n, 1n, epoch2Chunk1, [e2Leaf0]]);
  await expectRevert(settlement.tx(anyone, "applyProvenSharesChunk", [20261225n, 0n, epoch2Chunk0, [e2Leaf1]]), "ChunkAlreadyApplied", settlement.iface);

  assert.strictEqual(await splitter.call("totalShares"), 1000n);
  assert.strictEqual(await splitter.call("shares", pub1.address), 500n);
  assert.strictEqual(await splitter.call("shares", pub2.address), 300n);
  assert.strictEqual(await splitter.call("shares", pub3.address), 200n);

  // Fund splitter with 1000 USDC and confirm proportional payouts (500 / 300 / 200)
  await usdc.tx(owner, "transfer", [splitterAddr, ethers.parseUnits("1000", 6)]);
  assert.strictEqual(await splitter.call("availableAllotment", pub1.address, usdc.address), ethers.parseUnits("500", 6));
  assert.strictEqual(await splitter.call("availableAllotment", pub2.address, usdc.address), ethers.parseUnits("300", 6));
  assert.strictEqual(await splitter.call("availableAllotment", pub3.address, usdc.address), ethers.parseUnits("200", 6));

  // Irreversibly lock ZK-only settlement — first verify PendingSplitterTransfer guard (P2-1)
  await settlement.tx(owner, "transferSplitterOwnership", [admin.address]);
  await expectRevert(settlement.tx(owner, "setZkEnforced", [true]), "PendingSplitterTransfer", settlement.iface);
  await settlement.tx(owner, "cancelSplitterOwnershipTransfer", []);
  await expectRevert(settlement.tx(owner, "setZkEnforced", [false]), "CannotDisableZkEnforcement", settlement.iface);
  await settlement.tx(owner, "setZkEnforced", [true]);
  await expectRevert(settlement.tx(owner, "setImageId", [ethers.keccak256(ethers.toUtf8Bytes("other"))]), "ZkEnforcementLocked", settlement.iface);
  await expectRevert(settlement.tx(owner, "setVerifier", [anyone.address]), "ZkEnforcementLocked", settlement.iface);
  await expectRevert(settlement.tx(owner, "transferSplitterOwnership", [admin.address]), "ZkEnforcementLocked", settlement.iface);
  await expectRevert(settlement.tx(owner, "cancelSplitterOwnershipTransfer", []), "ZkEnforcementLocked", settlement.iface);
  await expectRevert(splitter.tx(admin, "setSharesMulti", [chunk0]), "NotOwner", splitter.iface);
});

test("Hardening pass (#160): fresh eth-splitter parity, Ownable2Step registries/escrows, and self-address guards", async () => {
  const env = await createTestEnv(6);
  const [owner, newOwner, outsider, minter, pendingMinter] = env.wallets;
  const usdc = await env.deploy(owner, "MockERC20", ["USD Coin", "USDC", 6]);
  const stray = await env.deploy(owner, "MockERC20", ["Stray", "STR", 18]);
  await usdc.tx(owner, "mint", [owner.address, ethers.parseUnits("1000", 6)]);
  await stray.tx(owner, "mint", [owner.address, ethers.parseEther("10")]);

  const tokens = [ethers.ZeroAddress, usdc.address];
  const factory = await env.deployDataUnionFactory(owner, tokens, owner.address);

  // 1. Fresh FtdpAdminSplitter includes UPSTREAM_PULL_GAS + self-target guards on sweepUnallocated & recoverNonSplitToken
  await factory.tx(owner, "createAdminDataUnion", ["hp-admin", "HP Admin", owner.address, tokens, ethers.ZeroAddress, 0n]);
  const adminSplitterAddr = await factory.call("allUnions", 0);
  const adminSplitter = env.bind(adminSplitterAddr, "FtdpAdminSplitter");
  assert.strictEqual(await adminSplitter.call("UPSTREAM_PULL_GAS"), 500000n);
  await usdc.tx(owner, "transfer", [adminSplitterAddr, ethers.parseUnits("100", 6)]);
  await adminSplitter.tx(owner, "saveRPS", []);
  await expectRevert(
    adminSplitter.tx(owner, "sweepUnallocated", [usdc.address, adminSplitterAddr, ethers.parseUnits("10", 6)]),
    "InvalidBeneficiary",
    adminSplitter.iface
  );
  await stray.tx(owner, "transfer", [adminSplitterAddr, ethers.parseEther("1")]);
  await expectRevert(
    adminSplitter.tx(owner, "recoverNonSplitToken", [stray.address, adminSplitterAddr, ethers.parseEther("1")]),
    "InvalidBeneficiary",
    adminSplitter.iface
  );

  // 2. Fresh FtdpShareToken & VotesSplitterShare include cancelMinterTransfer()
  await factory.tx(owner, "createERC20DataUnion", ["hp-erc20", "HP ERC20", "HPE", 100n, owner.address, minter.address, tokens, ethers.ZeroAddress, 0n]);
  const erc20Info = await factory.call("unionInfo", await factory.call("allUnions", 1));
  const shareTok = env.bind(erc20Info.sharesToken, "FtdpShareToken");
  await shareTok.tx(minter, "proposeMinter", [pendingMinter.address]);
  await shareTok.tx(minter, "cancelMinterTransfer", []);
  await expectRevert(shareTok.tx(pendingMinter, "acceptMinter", []), "NotPendingMinter", shareTok.iface);

  await factory.tx(owner, "createVotesDataUnion", ["hp-votes", "HP Votes", "HPV", 100n, owner.address, minter.address, tokens, ethers.ZeroAddress, 0n]);
  const votesInfo = await factory.call("unionInfo", await factory.call("allUnions", 2));
  const votesTok = env.bind(votesInfo.sharesToken, "VotesSplitterShare");
  await votesTok.tx(minter, "proposeMinter", [pendingMinter.address]);
  await votesTok.tx(minter, "cancelMinterTransfer", []);
  await expectRevert(votesTok.tx(pendingMinter, "acceptMinter", []), "NotPendingMinter", votesTok.iface);

  // 3. Ownable2Step across ClientConfigManager, AccessPermissions, ComputeToDataEscrow, DataCleanRoomEscrow + self-address guards
  const clientConfig = await env.deploy(owner, "ClientConfigManager", [owner.address]);
  const accessPermissions = await env.deploy(owner, "AccessPermissions", [clientConfig.address, owner.address]);
  const c2d = await env.deploy(owner, "ComputeToDataEscrow", [clientConfig.address, accessPermissions.address, owner.address]);
  const dcr = await env.deploy(owner, "DataCleanRoomEscrow", [owner.address]);

  for (const c of [clientConfig, accessPermissions, c2d, dcr]) {
    await c.tx(owner, "transferOwnership", [newOwner.address]);
    assert.strictEqual(await c.call("owner"), owner.address);
    assert.strictEqual(await c.call("pendingOwner"), newOwner.address);
    await expectRevert(c.tx(outsider, "acceptOwnership", []), "OwnableUnauthorizedAccount", c.iface);
    await c.tx(newOwner, "acceptOwnership", []);
    assert.strictEqual(await c.call("owner"), newOwner.address);
  }

  const depId = ethers.keccak256(ethers.toUtf8Bytes("dep:self-guard"));
  await clientConfig.tx(owner, "registerDeploymentWithSalt", [depId, owner.address, 0n]);
  const predictedDep = await clientConfig.call("predictDeploymentId", owner.address, depId);
  await expectRevert(
    c2d.tx(owner, "setDeploymentBeneficiary", [predictedDep, c2d.address]),
    "InvalidAddress",
    c2d.iface
  );
  await expectRevert(
    dcr.tx(owner, "createCleanRoom", [depId, dcr.address, usdc.address, 10n, 0n, ethers.ZeroHash]),
    "InvalidSplitter",
    dcr.iface
  );
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  PASS  ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL  ${t.name}`);
      console.error(err);
      failed++;
    }
  }
  console.log(`\nEVM Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
