import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { FunctionFragment, Interface, Wallet } from "ethers";
import {
  ACCESS_PERMISSIONS_ABI,
  ACCESS_PERMISSIONS_COMPILED_ABI,
  ADMIN_SPLITTER_ABI,
  ADMIN_SPLITTER_COMPILED_ABI,
  anchorInstructionDiscriminator,
  buildAdminModifySharesInstruction,
  buildAdminWithdrawInstruction,
  buildSplRegisterInstruction,
  buildSplWithdrawInstruction,
  CLIENT_CONFIG_ABI,
  CLIENT_CONFIG_COMPILED_ABI,
  ConsentMerkleTree,
  DATA_UNION_FACTORY_ABI,
  DATA_UNION_FACTORY_COMPILED_ABI,
  decodeBase58,
  decryptDatasetPayload,
  deriveAdminUnionPdas,
  deriveAssociatedTokenAddress,
  deriveScopedDatasetKeyHex,
  deriveSplUnionPdas,
  encodeAvailableAllotmentCall,
  encodeBase58,
  encodeWithdrawAllCall,
  encryptDatasetPayload,
  ETH_MAINNET_USDC_ADDRESS,
  findProgramAddressSync,
  FTDP_SLS_V2_ABIS,
  hashUserId,
  isClaimableSolanaWallet,
  isOnEd25519Curve,
  isValidPayoutWallet,
  isValidSolanaPubkey,
  MARKET_ABI,
  MARKET_COMPILED_ABI,
  normalizeDomainInput,
  normalizeOptInFlags,
  signSetBeneficiaryMeta,
  signSetSharesMultiMeta,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
  SolanaDataUnionClient,
  SPL_TOKEN_PROGRAM_ID,
  SPLITTER_SELECTORS,
  STANDARD_CONSENT_FLAG_DEFINITIONS,
  STANDARD_CONSENT_FLAGS,
  SYSTEM_PROGRAM_ID,
} from "../index";

test("ConsentMerkleTree builds deterministic roots and verifies proofs", () => {
  const u1 = hashUserId("panorama", "alice");
  const u2 = hashUserId("panorama", "bob");
  const u3 = hashUserId("top-news", "carol");

  const treeA = new ConsentMerkleTree([
    { uidHash: u1, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING },
    { uidHash: u2, flags: STANDARD_CONSENT_FLAGS.ANALYTICS },
    { uidHash: u3, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION },
  ]);

  // Reverse input order must yield identical root
  const treeB = new ConsentMerkleTree([
    { uidHash: u3, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION },
    { uidHash: u2, flags: STANDARD_CONSENT_FLAGS.ANALYTICS },
    { uidHash: u1, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING },
  ]);

  assert.equal(treeA.root, treeB.root);

  const proof1 = treeA.getProof(u1);
  assert.ok(proof1);
  assert.equal(ConsentMerkleTree.verify(proof1.proof, treeA.root, u1, proof1.flags), true);
  assert.equal(ConsentMerkleTree.verify(proof1.proof, treeA.root, u1, 999n), false);
});

test("EIP-712 helpers sign SetSharesMulti and SetBeneficiary payloads cleanly", async () => {
  const wallet = new Wallet("0x" + "11".repeat(32));
  const splitterAddress = "0x000000000000000000000000000000000000dEaD";

  const sharesSig = await signSetSharesMultiMeta(wallet, {
    splitterAddress,
    chainId: 1n,
    updates: [{ shareholder: wallet.address, shares: 500n }],
    nonce: 0n,
    deadline: 1999999999n,
  });
  assert.equal(sharesSig.r.length, 66);
  assert.equal(sharesSig.s.length, 66);
  assert.ok(sharesSig.v === 27 || sharesSig.v === 28);

  const benSig = await signSetBeneficiaryMeta(wallet, {
    splitterAddress,
    chainId: 1n,
    user: wallet.address,
    beneficiary: "0x000000000000000000000000000000000000bEEF",
    nonce: 0n,
    deadline: 1999999999n,
  });
  assert.equal(benSig.r.length, 66);
  assert.ok(benSig.v === 27 || benSig.v === 28);
});

test("SolanaDataUnionClient builds admin modify_shares and SPL transfer-hook withdraw plans", () => {
  const prog = "FTDP111111111111111111111111111111111111111";
  const pda = "Cmmt111111111111111111111111111111111111111";
  const mint = "CmtM111111111111111111111111111111111111111";
  const owner = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const user = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";

  assert.equal(isValidSolanaPubkey(owner), true);
  assert.equal(isValidSolanaPubkey("0x1234"), false);
  // Must enforce exact 32-byte Base58 decoded length (not just regex 32..44 chars)
  assert.equal(isValidSolanaPubkey("1".repeat(44)), false);
  assert.equal(isValidSolanaPubkey("z".repeat(44)), false);
  assert.equal(encodeBase58(decodeBase58(owner)), owner);
  assert.equal(SOLANA_MAINNET_PROGRAMS.usdcMint, SOLANA_MAINNET_USDC_MINT);
  assert.equal(SOLANA_MAINNET_PROGRAMS.ethereumUsdcAddress, ETH_MAINNET_USDC_ADDRESS);
  assert.equal(STANDARD_CONSENT_FLAG_DEFINITIONS.length, 5);
  assert.equal(isValidPayoutWallet("solana-usdc", owner), true);
  assert.equal(isValidPayoutWallet("solana-usdc", "1".repeat(44)), false);
  assert.equal(isValidPayoutWallet("ethereum-usdc", ETH_MAINNET_USDC_ADDRESS), true);
  assert.equal(isValidPayoutWallet("ethereum-usdc", owner), false);
  assert.equal(normalizeDomainInput("https://Example.COM/path"), "example.com");
  assert.throws(() => normalizeOptInFlags([{ bit: -1, name: "Bad", description: "" }]));
  assert.throws(() => normalizeOptInFlags([{ bit: 256, name: "Bad", description: "" }]));
  assert.throws(() =>
    normalizeOptInFlags([
      { bit: 1, name: "A", description: "" },
      { bit: 1, name: "B", description: "" },
    ])
  );

  const adminClient = new SolanaDataUnionClient({
    cluster: "mainnet-beta",
    programId: prog,
    splitterPda: pda,
    variant: "admin",
  });
  const plans = adminClient.buildAdminShareUpdates(owner, [{ shareholder: user, shares: "300" }]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].instruction, "modify_shares");
  assert.equal(plans[0].args.shares, "300");

  const splClient = new SolanaDataUnionClient({
    cluster: "mainnet-beta",
    programId: prog,
    splitterPda: pda,
    variant: "spl-transfer-hook",
    shareMint: mint,
  });
  const withdrawPlan = splClient.buildWithdrawPlan({ userPubkey: user, tokenIndex: 1, amount: "0" });
  assert.equal(withdrawPlan.instruction, "withdraw");
  assert.equal(withdrawPlan.args.tokenIndex, 1);
  assert.equal(withdrawPlan.accounts.mint, mint);
  assert.throws(() => splClient.buildAdminShareUpdates(owner, [{ shareholder: user, shares: "300" }]));
});

test("ConsentMerkleTree normalizes uidHash casing deterministically and decryptDatasetPayload validates key length", () => {
  const u1 = hashUserId("panorama", "alice");
  const u2 = hashUserId("panorama", "bob");
  const tLower = new ConsentMerkleTree([
    { uidHash: u1.toLowerCase(), flags: 2n },
    { uidHash: u2.toLowerCase(), flags: 4n },
  ]);
  const tMixed = new ConsentMerkleTree([
    { uidHash: u1.toUpperCase().replace("0X", "0x"), flags: 2n },
    { uidHash: u2.toLowerCase(), flags: 4n },
  ]);
  assert.equal(tLower.root, tMixed.root);

  const key = deriveScopedDatasetKeyHex("sdk-master-secret", "0xdep1", "0xdata1");
  const env = encryptDatasetPayload({ ok: true }, key, "0xdep1:0xdata1");
  assert.throws(() => decryptDatasetPayload(env, "abcd", "0xdep1:0xdata1"), /32 bytes/);
});

test("Client-side AES-256-GCM dataset encryption enforces context AAD and detects tampering", () => {
  const key = deriveScopedDatasetKeyHex("sdk-master-secret", "0xdep1", "0xdata1");
  const ctx = "0xdep1:0xdata1";
  const envelope = encryptDatasetPayload({ records: 42, topic: "news" }, key, ctx);

  const decrypted = decryptDatasetPayload<{ records: number; topic: string }>(envelope, key, ctx);
  assert.equal(decrypted.records, 42);
  assert.equal(decrypted.topic, "news");

  // Wrong context must fail
  assert.throws(() => decryptDatasetPayload(envelope, key, "0xdep2:0xdata1"));
  // Tampered auth tag must fail
  const tampered = { ...envelope, authTagHex: "00".repeat(16) };
  assert.throws(() => decryptDatasetPayload(tampered, key, ctx));
});

test("Embeddable <head> snippet classifies PII, hard-blocks secrets/passwords/auth cookies, and posts to /v1/records", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  assert.ok(fs.existsSync(snippetPath), `Expected built snippet at ${snippetPath}`);
  const source = fs.readFileSync(snippetPath, "utf8");

  const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sandbox: Record<string, unknown> = {
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    fetch: async (url: string, init?: { body?: string }) => {
      capturedRequests.push({
        url,
        body: JSON.parse(init?.body || "{}"),
      });
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    _classifyFormFields: (
      fields: Array<{ name: string; type?: string; value: string; ignore?: boolean }>,
      extraPii?: string[]
    ) => { anon: Record<string, string>; pii: Record<string, string> };
    _extractSafeCookies: (
      cookieStr: string,
      allowed?: string[]
    ) => { presentKeys: string[]; values: Record<string, string> };
    _extractUtmParams: (search: string) => Record<string, string>;
    init: (cfg: Record<string, unknown>) => unknown;
    track: (eventName: string, anon?: Record<string, unknown>, pii?: Record<string, unknown>) => Promise<unknown>;
  };

  // 1. Form field classification: hard-block passwords/payment/secrets, segregate PII vs anon
  const classified = FTDP._classifyFormFields(
    [
      { name: "plan", type: "select-one", value: "pro" },
      { name: "topic", type: "text", value: "open-protocols" },
      { name: "email", type: "email", value: "alice@example.com" },
      { name: "phone", type: "tel", value: "+1-555-0100" },
      { name: "full_name", type: "text", value: "Alice" },
      { name: "member_handle", type: "text", value: "@alice" },
      { name: "password", type: "password", value: "SuperSecret123!" },
      { name: "cvv", type: "text", value: "999" },
      { name: "credit_card", type: "text", value: "4111-1111" },
      { name: "ssn", type: "text", value: "123-45-6789" },
      { name: "csrf_token", type: "hidden", value: "tok_xyz" },
      { name: "resume", type: "file", value: "cv.pdf" },
      { name: "internal_note", type: "text", value: "skip-me", ignore: true },
    ],
    ["member_handle"]
  );

  assert.deepEqual({ ...classified.anon }, { plan: "pro", topic: "open-protocols" });
  assert.deepEqual(
    { ...classified.pii },
    {
      email: "alice@example.com",
      phone: "+1-555-0100",
      full_name: "Alice",
      member_handle: "@alice",
    }
  );
  for (const forbidden of ["password", "cvv", "credit_card", "ssn", "csrf_token", "resume", "internal_note"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(classified.anon, forbidden), false);
    assert.equal(Object.prototype.hasOwnProperty.call(classified.pii, forbidden), false);
  }

  // 2. Cookie sanitization: hard-block auth/session/jwt/csrf cookies; allowlist values only
  const cookies = FTDP._extractSafeCookies(
    "session_id=abc; jwt=eyJ123; auth_token=secret; csrf_token=xyz; theme=dark; locale=en-US; ab_bucket=B",
    ["theme", "locale"]
  );
  assert.deepEqual([...cookies.presentKeys], ["theme", "locale", "ab_bucket"]);
  assert.deepEqual({ ...cookies.values }, { theme: "dark", locale: "en-US" });

  // 3. UTM parameter extraction
  const utm = FTDP._extractUtmParams("?utm_source=newsletter&utm_campaign=launch&ref=ignore");
  assert.deepEqual({ ...utm }, { utm_source: "newsletter", utm_campaign: "launch" });

  // 4. End-to-end FTDP.init + setConsent + FTDP.track emits POST /v1/records with segregated anon, payoutRail & pii
  const FTDPFull = FTDP as typeof FTDP & { setConsent: (f: string) => unknown };
  FTDPFull.init({
    endpoint: "https://node.fairtradedata.org/",
    deploymentId: "0x" + "ab".repeat(32),
    namespace: "example.com",
    userId: "user-42",
    payoutRail: "solana-usdc",
    contributorWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    consentFlags: "0",
    autoCapture: { pageViews: true },
  });
  // Zero consent blocks explicit track() and initial page_view
  const skipped = (await FTDPFull.track("form_submit", { fields: classified.anon }, classified.pii)) as {
    skipped?: boolean;
  };
  assert.equal(skipped.skipped, true);
  assert.equal(capturedRequests.length, 0);

  // Granting consent via setConsent() triggers deferred initial page_view and enables track()
  FTDPFull.setConsent("7");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(capturedRequests.length, 1);
  assert.equal((capturedRequests[0].body.anon as Record<string, string>).event, "page_view");
  assert.equal((capturedRequests[0].body.anon as Record<string, string>).payoutRail, "solana-usdc");

  await FTDPFull.track("form_submit", { fields: classified.anon }, classified.pii);

  assert.equal(capturedRequests.length, 2);
  assert.equal(capturedRequests[1].url, "https://node.fairtradedata.org/v1/records");
  assert.equal(capturedRequests[1].body.flags, "7");
  assert.deepEqual((capturedRequests[1].body.pii as Record<string, string>).email, "alice@example.com");
  assert.equal(
    (capturedRequests[1].body.anon as Record<string, string>).contributorWallet,
    "0x90F79bf6EB2c4f870365E785982E1f101E93b906"
  );
  assert.equal((capturedRequests[1].body.anon as Record<string, string>).payoutRail, "solana-usdc");
});

test("P0-4a ABI Drift Guard: every sdk/src/evm.ts ABI fragment matches compiled @ftdp/contracts artifacts", () => {
  const buildDir = path.resolve(__dirname, "../../../contracts/build");
  const hasCompiledBuild = fs.existsSync(buildDir);

  const pairs: Array<[string, readonly string[], string, readonly unknown[]]> = [
    ["ADMIN_SPLITTER_ABI", ADMIN_SPLITTER_ABI, "AdminControlledSplitter", ADMIN_SPLITTER_COMPILED_ABI],
    ["DATA_UNION_FACTORY_ABI", DATA_UNION_FACTORY_ABI, "DataUnionFactory", DATA_UNION_FACTORY_COMPILED_ABI],
    ["ACCESS_PERMISSIONS_ABI", ACCESS_PERMISSIONS_ABI, "AccessPermissions", ACCESS_PERMISSIONS_COMPILED_ABI],
    ["MARKET_ABI", MARKET_ABI, "Market", MARKET_COMPILED_ABI],
    ["CLIENT_CONFIG_ABI", CLIENT_CONFIG_ABI, "ClientConfigManager", CLIENT_CONFIG_COMPILED_ABI],
  ];

  for (const [abiName, sdkAbi, contractName, bundledAbi] of pairs) {
    const rawAbi = hasCompiledBuild
      ? JSON.parse(fs.readFileSync(path.join(buildDir, `${contractName}.json`), "utf8")).abi
      : bundledAbi;
    const compiledIface = new Interface(rawAbi as never);
    const sdkIface = new Interface(sdkAbi);

    for (const frag of sdkIface.fragments) {
      if (FunctionFragment.isFragment(frag)) {
        const sig = frag.format("sighash");
        const compiled = compiledIface.getFunction(sig);
        assert.ok(compiled, `${abiName} declares unknown or mismatched function ${frag.format("full")} on ${contractName}`);
        const sdkOutputs = frag.outputs.map((o) => o.format("minimal"));
        const compiledOutputs = compiled.outputs.map((o) => o.format("minimal"));
        assert.deepEqual(
          sdkOutputs,
          compiledOutputs,
          `${abiName} return types for ${sig} drifted from ${contractName}`
        );
      } else if (frag.type === "event") {
        const sig = frag.format("sighash");
        assert.ok(
          compiledIface.getEvent(sig),
          `${abiName} declares unknown event ${frag.format("full")} on ${contractName}`
        );
      }
    }
  }

  // Verify releaseUnallocated() is strictly 0-argument and SLS v2 compiled ABIs are exported
  const adminIface = new Interface(ADMIN_SPLITTER_ABI);
  assert.ok(adminIface.getFunction("releaseUnallocated()"));
  assert.equal(SPLITTER_SELECTORS.availableAllotment, "0xaf8380b0");
  assert.equal(SPLITTER_SELECTORS.withdrawAll, "0x09cae2c8");
  assert.ok(encodeAvailableAllotmentCall(ETH_MAINNET_USDC_ADDRESS, ETH_MAINNET_USDC_ADDRESS).startsWith("0xaf8380b0"));
  assert.ok(encodeWithdrawAllCall(ETH_MAINNET_USDC_ADDRESS, ETH_MAINNET_USDC_ADDRESS).startsWith("0x09cae2c8"));
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.Market) && FTDP_SLS_V2_ABIS.Market.length > 0);
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.AccessPermissions) && FTDP_SLS_V2_ABIS.AccessPermissions.length > 0);
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.ClientConfigManager) && FTDP_SLS_V2_ABIS.ClientConfigManager.length > 0);
});

test("P0-6 Solana PDA derivation, Anchor TransactionInstruction builders, and isClaimableSolanaWallet", () => {
  const creator = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";
  const user = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const offCurveMint = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
  const shareMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  // isClaimableSolanaWallet accepts real on-curve wallets and rejects executable program IDs & off-curve PDAs
  assert.equal(isClaimableSolanaWallet(creator), true);
  assert.equal(isClaimableSolanaWallet(user), true);
  assert.equal(isClaimableSolanaWallet(offCurveMint), false);
  assert.equal(isClaimableSolanaWallet(offCurveMint, { allowOffCurve: true }), true);
  assert.equal(isClaimableSolanaWallet(SYSTEM_PROGRAM_ID), false);
  assert.equal(isClaimableSolanaWallet(SPL_TOKEN_PROGRAM_ID), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_MAINNET_PROGRAMS.adminUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_MAINNET_PROGRAMS.splUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_DEVNET_PROGRAMS.adminUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_DEVNET_PROGRAMS.splUnion.programId), false);
  assert.equal(isClaimableSolanaWallet("0x1234"), false);

  // Derived PDAs must be valid 32-byte off-curve addresses
  const adminPdas = deriveAdminUnionPdas({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    splitterId: "ftdp-panorama-v1",
    creator,
    user,
  });
  assert.equal(isValidSolanaPubkey(adminPdas.splitterInfo), true);
  assert.equal(isOnEd25519Curve(decodeBase58(adminPdas.splitterInfo)), false);
  assert.equal(isClaimableSolanaWallet(adminPdas.splitterInfo), false);
  assert.equal(isValidSolanaPubkey(adminPdas.tokenStats), true);
  assert.equal(isValidSolanaPubkey(adminPdas.userInfo!), true);
  assert.equal(isValidSolanaPubkey(adminPdas.balanceInfo!), true);

  // Cross-check PDA derivation determinism
  const [pdaAgain, bumpAgain] = findProgramAddressSync(
    ["ftdp-panorama-v1", decodeBase58(creator)],
    SOLANA_MAINNET_PROGRAMS.adminUnion.programId
  );
  assert.equal(pdaAgain, adminPdas.splitterInfo);
  assert.equal(bumpAgain, adminPdas.splitterBump);

  // Derive USDC ATA and build real Anchor admin-union instructions
  const vaultUsdcAta = deriveAssociatedTokenAddress(adminPdas.splitterInfo, SOLANA_MAINNET_USDC_MINT);
  assert.equal(isValidSolanaPubkey(vaultUsdcAta), true);
  assert.equal(isOnEd25519Curve(decodeBase58(vaultUsdcAta)), false);

  const modIx = buildAdminModifySharesInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    signer: creator,
    splitterInfo: adminPdas.splitterInfo,
    shareholder: user,
    shares: 1000n,
    vaultTokenAccount: vaultUsdcAta,
  });
  assert.equal(modIx.programId, SOLANA_MAINNET_PROGRAMS.adminUnion.programId);
  assert.equal(modIx.keys.length, 6);
  assert.equal(modIx.data.length, 8 + 32 + 8);
  assert.deepEqual(modIx.data.subarray(0, 8), anchorInstructionDiscriminator("modify_shares"));

  const withdrawIx = buildAdminWithdrawInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    user,
    splitterInfo: adminPdas.splitterInfo,
    amount: 0n,
    payoutMint: SOLANA_MAINNET_USDC_MINT,
  });
  assert.equal(withdrawIx.keys.length, 9);
  assert.equal(withdrawIx.keys[8].pubkey, SPL_TOKEN_PROGRAM_ID);
  assert.equal(withdrawIx.data.length, 16);

  // Build real Anchor spl-union instructions
  const userShareAta = deriveAssociatedTokenAddress(user, shareMint);
  const splPdas = deriveSplUnionPdas({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    shareMint,
    userTokenAccount: userShareAta,
  });
  assert.equal(isOnEd25519Curve(decodeBase58(splPdas.splitterInfo)), false);
  const regIx = buildSplRegisterInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    payer: user,
    shareMint,
    shareTokenAccount: userShareAta,
  });
  assert.equal(regIx.keys.length, 6);
  assert.equal(regIx.data.length, 8 + 32);

  const splWithdrawIx = buildSplWithdrawInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    user,
    shareMint,
    userShareTokenAccount: userShareAta,
    tokenIndex: 0,
    amount: 0n,
    splitMint: SOLANA_MAINNET_USDC_MINT,
  });
  assert.equal(splWithdrawIx.keys.length, 10);
  assert.equal(splWithdrawIx.data.length, 8 + 1 + 8);
});

test("P0-6 Dual ESM + CJS build loads cleanly via native ESM import()", async () => {
  const esmEntry = path.resolve(__dirname, "../esm/index.js");
  const esmAbis = path.resolve(__dirname, "../esm/abis.js");
  assert.ok(fs.existsSync(esmEntry), `Missing ESM build at ${esmEntry}`);
  assert.ok(fs.existsSync(esmAbis), `Missing ESM abis build at ${esmAbis}`);
  const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<Record<string, unknown>>;
  const mod = await nativeImport(`file://${esmEntry.replace(/\\/g, "/")}`);
  const abisMod = await nativeImport(`file://${esmAbis.replace(/\\/g, "/")}`);
  assert.equal(typeof mod.isClaimableSolanaWallet, "function");
  assert.equal(typeof mod.findProgramAddressSync, "function");
  assert.ok(Array.isArray(abisMod.MARKET_COMPILED_ABI));
  assert.ok(
    Array.isArray((mod.FTDP_SLS_V2_ABIS as Record<string, unknown>).AccessPermissions)
  );
});
