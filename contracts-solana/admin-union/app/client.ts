import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { MultiSplitterSolana } from "../target/types/multi_splitter_solana";

const web3 = anchor.web3

//all accounts needed to get user bal

class MultiSplitterClient {
    public program: Program<MultiSplitterSolana>
    public splitterInfoPda: anchor.web3.PublicKey
    public signer: anchor.web3.PublicKey

    constructor(program: Program<MultiSplitterSolana>, splitterInfoPda: anchor.web3.PublicKey, signer: anchor.web3.PublicKey) {
        this.program = program
        this.splitterInfoPda = splitterInfoPda
        this.signer = signer
    }


    public async accountsInitialize() {
        return {
            signer: this.signer,
            splitterInfo: this.splitterInfoPda,
            solTokenStats: await this.solPda(),
            systemProgram: anchor.web3.SystemProgram.programId,
        }
    }
    public async accountsAddModifyUser(user: anchor.web3.PublicKey) {
        return {
            ... await this.accountsInitialize(),
            userInfo: await this.userPda(user),
            solBalanceInfo: await this.solBalPda(user),
        }
    }
    
    public async accountsTransferOwnership() {
        return {
            signer: this.signer,
            splitterInfo: this.splitterInfoPda,
        }
    }

    public async accountsReleaseUnallocated() {
        return {
            signer: this.signer,
            splitterInfo: this.splitterInfoPda,
            solTokenStats: await this.solPda(),
        }
    }

    public async accountsWithdraw(user: anchor.web3.PublicKey, signer: anchor.web3.PublicKey = user) {
        return {
            signer,
            splitterInfo: this.splitterInfoPda,
            solTokenStats: await this.solPda(),
            userInfo: await this.userPda(user),
            solBalanceInfo: await this.solBalPda(user),
            user,
        }
    }
    public async splitterInfo() {
        return await this.program.account.splitterInfo.fetch(this.splitterInfoPda)
    }
    public async solPda() {
        const [solInfoPda,] = await web3.PublicKey.findProgramAddressSync([this.splitterInfoPda.toBuffer(), Buffer.from("SOL")], this.program.programId);
        return solInfoPda
    }

    public async solInfo() {
        return this.program.account.tokenStats.fetch(await this.solPda())
    }

    public async solBalPda(user: anchor.web3.PublicKey) {
        const [balInfoPda,] = await web3.PublicKey.findProgramAddressSync([this.splitterInfoPda.toBuffer(), user.toBuffer(), Buffer.from("SOL")], this.program.programId);
        return balInfoPda
    }

    public async solBalInfo(user: anchor.web3.PublicKey) {
        return this.program.account.balanceInfo.fetch(await this.solBalPda(user))
    }

    public async userPda(user: anchor.web3.PublicKey) {
        const [userInfoPda,] = await web3.PublicKey.findProgramAddressSync([this.splitterInfoPda.toBuffer(), user.toBuffer()], this.program.programId);
        return userInfoPda
    }


    /*
      0 means user accounts created and 0 shares
      -1 means user accounts not created
    */
    public async getShares(user: anchor.web3.PublicKey) {
        return this.userInfo(user).then((info) => {
            return info.shares
        }).catch((reason) => {
            return new BN(-1)
        })
    }

    public async userInfo(user: anchor.web3.PublicKey) {
        return this.program.account.userInfo.fetch(await this.userPda(user))
    }

    public async allInfo(user: anchor.web3.PublicKey) {
        const splitterInfo = await this.splitterInfo()
        const solInfo = await this.solInfo()
        const balInfo = await this.solBalInfo(user)
        const userInfo = await this.userInfo(user)
        return { splitterInfo, solInfo, balInfo, userInfo }
    }


    public async getBalance(user: anchor.web3.PublicKey) {
        const a = await this.allInfo(user)
        const RPS_PRECISION = new BN("1000000000000000000")
        const payoutMint: anchor.web3.PublicKey = a.splitterInfo.payoutMint

        let currentBalance: BN
        if (payoutMint.equals(web3.PublicKey.default)) {
            const lamports = await this.program.provider.connection.getBalance(this.splitterInfoPda)
            const net = new BN(lamports).sub(a.splitterInfo.initialLamports)
            currentBalance = net.isNeg() ? new BN(0) : net
        } else {
            const TOKEN_PROGRAM_ID = new web3.PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
            const ASSOCIATED_TOKEN_PROGRAM_ID = new web3.PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
            const [vaultAta] = web3.PublicKey.findProgramAddressSync(
                [this.splitterInfoPda.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), payoutMint.toBuffer()],
                ASSOCIATED_TOKEN_PROGRAM_ID
            )
            const acct = await this.program.provider.connection.getAccountInfo(vaultAta)
            if (!acct || acct.data.length < 72) {
                currentBalance = new BN(0)
            } else {
                currentBalance = new BN(acct.data.subarray(64, 72), "le")
            }
        }

        const totalReceived = currentBalance.add(a.solInfo.totalWithdrawn)
        const unaccountedRaw = totalReceived.sub(a.solInfo.lastRecordedTotalReceived)
        const unaccountedTokens = unaccountedRaw.isNeg() ? new BN(0) : unaccountedRaw

        let rps = new BN(a.solInfo.lastRecordedRps.toString())
        if (!a.splitterInfo.totalShares.eqn(0)) {
            const deltaRps = unaccountedTokens.mul(RPS_PRECISION).div(a.splitterInfo.totalShares)
            rps = rps.add(deltaRps)
        }

        const userRps = new BN(a.balInfo.rpsAtLastShareChange.toString())
        const rpsDiff = rps.sub(userRps)
        const unrecordedAllotment = rpsDiff.isNeg()
            ? new BN(0)
            : a.userInfo.shares.mul(rpsDiff).div(RPS_PRECISION)
        const totalAllotment = unrecordedAllotment.add(a.balInfo.accrual)
        const available = totalAllotment.sub(a.balInfo.withdrawn)
        return available.isNeg() ? new BN(0) : available
    }

    public async debugInfo(user: anchor.web3.PublicKey) {
        const a = await this.allInfo(user)
        const bal = await this.getBalance(user)
        console.log(`debugInfo ${user}: lamports ${await this.program.provider.connection.getBalance(user)} splitterBal ${bal}:\n ${JSON.stringify(a, null, 2)}`)
    }

}

export default MultiSplitterClient