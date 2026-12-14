import React, { createContext, useContext, useMemo } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";

export const DEFAULT_PRIVY_APP_ID =
  (import.meta.env.VITE_PRIVY_APP_ID as string) || "cmxku6cqj002s0hl54p77jocq";

export interface FtdpAuthContextValue {
  privyEnabled: boolean;
  ready: boolean;
  authenticated: boolean;
  privyUserId: string;
  email: string;
  solanaWallet: string;
  evmWallet: string;
  login: () => void;
  logout: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
}

const FALLBACK_AUTH: FtdpAuthContextValue = {
  privyEnabled: false,
  ready: true,
  authenticated: false,
  privyUserId: "",
  email: "",
  solanaWallet: "",
  evmWallet: "",
  login: () => {},
  logout: async () => {},
  getAccessToken: async () => null,
};

const FtdpAuthContext = createContext<FtdpAuthContextValue>(FALLBACK_AUTH);

export function useFtdpAuth(): FtdpAuthContextValue {
  return useContext(FtdpAuthContext);
}

function PrivyBridge({ children }: { children: React.ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();

  const value = useMemo<FtdpAuthContextValue>(() => {
    const linked = Array.isArray(user?.linkedAccounts) ? user.linkedAccounts : [];

    let solanaWallet = "";
    let evmWallet = "";
    for (const acc of linked) {
      if (acc.type === "wallet" && "address" in acc && typeof acc.address === "string") {
        const chainType = "chainType" in acc ? String(acc.chainType || "") : "";
        if (chainType === "solana" && !solanaWallet) {
          solanaWallet = acc.address;
        } else if (chainType === "ethereum" && !evmWallet) {
          evmWallet = acc.address;
        }
      }
    }

    // Fallback to top-level user.wallet if linkedAccounts didn't tag chainType
    if (!evmWallet && user?.wallet?.address && user.wallet.address.startsWith("0x")) {
      evmWallet = user.wallet.address;
    } else if (!solanaWallet && user?.wallet?.address && !user.wallet.address.startsWith("0x")) {
      solanaWallet = user.wallet.address;
    }

    const email =
      user?.email?.address ||
      (user?.google && "email" in user.google && typeof user.google.email === "string"
        ? user.google.email
        : "") ||
      "";

    return {
      privyEnabled: true,
      ready,
      authenticated,
      privyUserId: user?.id || "",
      email,
      solanaWallet,
      evmWallet,
      login: () => login(),
      logout: async () => {
        await logout();
      },
      getAccessToken: async () => {
        try {
          return await getAccessToken();
        } catch {
          return null;
        }
      },
    };
  }, [ready, authenticated, user, login, logout, getAccessToken]);

  return <FtdpAuthContext.Provider value={value}>{children}</FtdpAuthContext.Provider>;
}

class PrivyErrorBoundary extends React.Component<
  { children: React.ReactNode; fallbackChildren: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode; fallbackChildren: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch() {
    // Gracefully fall back to non-Privy wallet mode if Privy fails to initialize on an unwhitelisted origin
  }

  render() {
    if (this.state.hasError) {
      return (
        <FtdpAuthContext.Provider value={FALLBACK_AUTH}>
          {this.props.fallbackChildren}
        </FtdpAuthContext.Provider>
      );
    }
    return this.props.children;
  }
}

export function PrivyAuthProvider({ children }: { children: React.ReactNode }) {
  const appId = DEFAULT_PRIVY_APP_ID.trim();
  if (!appId) {
    return <FtdpAuthContext.Provider value={FALLBACK_AUTH}>{children}</FtdpAuthContext.Provider>;
  }

  return (
    <PrivyErrorBoundary fallbackChildren={children}>
      <PrivyProvider
        appId={appId}
        config={{
          appearance: {
            theme: "light",
            accentColor: "#E49C30",
            logo: "/images/hero-logo.png",
            landingHeader: "Sign in to Fair Trade Data",
            loginMessage:
              "Sign in with email, Google, or a wallet to create your Solana & Ethereum USDC payout wallets.",
          },
          loginMethods: ["email", "google", "wallet"],
          embeddedWallets: {
            solana: {
              createOnLogin: "users-without-wallets",
            },
            ethereum: {
              createOnLogin: "users-without-wallets",
            },
          },
        }}
      >
        <PrivyBridge>{children}</PrivyBridge>
      </PrivyProvider>
    </PrivyErrorBoundary>
  );
}
