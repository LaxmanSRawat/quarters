import { useEffect, useRef, useState } from "react";
import { Wallet, TriangleAlert, Eye, ChevronDown, Copy, Check, ExternalLink, LogOut, Menu, X } from "lucide-react";
import { shortAddress } from "@quarters/shared";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { useRoute } from "./route.ts";
import { LeasePage } from "./LeasePage.tsx";
import { CreateLease } from "./CreateLease.tsx";
import { MyLeases, FindResults } from "./MyLeases.tsx";
import { Empty } from "./Empty.tsx";

export function App() {
  const route = useRoute();
  return (
    <>
      <TopBar active={route.name} />
      <NetworkNotice />
      <main className="q-main" id="main">
        {route.name === "lease" && <LeasePage address={route.address} />}
        {route.name === "find" && <FindResults hash={route.hash} />}
        {route.name === "bad-link" && (
          <Empty
            img="/img/empty/not-found.webp"
            title="That lease link doesn't work"
            body="Check the link your landlord sent. A lease address starts with 0x and has 40 more characters; a lease fingerprint has 64."
            action={{ href: "/app/", label: "Go to my leases" }}
          />
        )}
        {route.name === "create" && <CreateLease />}
        {route.name === "leases" && <MyLeases />}
      </main>
    </>
  );
}

function TopBar({ active }: { active: string }) {
  const w = useWallet();
  return (
    <header className="q-top">
      <a className="skip" href="#main">Skip to content</a>
      <a className="q-top__logo" href="/">
        <img src="/brand/quarters-mark.svg" alt="" width="28" height="28" />
        Quarters
      </a>
      <nav className="q-top__nav" aria-label="App">
        <a href="/app/" aria-current={active === "leases" ? "page" : undefined}>My leases</a>
        <a href="/app/#create" aria-current={active === "create" ? "page" : undefined}>Create a lease</a>
        <a href="/start/">Get started</a>
      </nav>
      {w.status === "connected" && w.address ? (
        <WalletChip />
      ) : (
        <button className="q-btn q-btn--primary" onClick={w.connect} disabled={w.status === "connecting"}>
          <Wallet size={18} strokeWidth={1.75} aria-hidden="true" />
          {w.status === "connecting" ? "Waiting for MetaMask…" : "Connect wallet"}
        </button>
      )}
      <PhoneMenu active={active} />
    </header>
  );
}

/** Below 720px the nav links fold into this menu. */
function PhoneMenu({ active }: { active: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", close);
    window.addEventListener("hashchange", () => setOpen(false), { once: true });
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  return (
    <div className="q-menu">
      <button className="q-iconbtn q-menu__btn" aria-expanded={open} aria-controls="phone-menu" aria-label={open ? "Close the menu" : "Open the menu"} onClick={() => setOpen(!open)}>
        {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
      </button>
      {open && (
        <nav className="q-menu__pop" id="phone-menu" aria-label="App">
          <a href="/app/" aria-current={active === "leases" ? "page" : undefined} onClick={() => setOpen(false)}>My leases</a>
          <a href="/app/#create" aria-current={active === "create" ? "page" : undefined} onClick={() => setOpen(false)}>Create a lease<span>For landlords</span></a>
          <a href="/start/">Get started</a>
          <a href="/questions/">Questions</a>
        </nav>
      )}
    </div>
  );
}

/** Which wallet and account the app is using, with copy, Etherscan and disconnect. */
function WalletChip() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const address = w.address ?? "";
  const copy = async () => {
    await navigator.clipboard?.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="q-walletmenu" ref={box}>
      <button className="q-wallet" aria-expanded={open} aria-controls="wallet-pop" onClick={() => setOpen(!open)} title={address}>
        {w.walletName === "MetaMask" ? (
          <img src="/img/icons/metamask.svg" alt="" width="20" height="19" />
        ) : (
          <Wallet size={18} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span className="q-wallet__addr">{shortAddress(address)}</span>
        <span className={w.wrongNetwork ? "q-wallet__net is-wrong" : "q-wallet__net"}>{w.wrongNetwork ? "Wrong network" : NETWORK.label}</span>
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className="q-walletmenu__pop" id="wallet-pop">
          <p className="q-walletmenu__label">Connected with {w.walletName} on {NETWORK.label}</p>
          <code className="q-walletmenu__addr">{address}</code>
          <div className="q-walletmenu__actions">
            <button className="q-btn q-btn--small" onClick={copy}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              {copied ? "Copied" : "Copy address"}
            </button>
            {NETWORK.explorer && (
              <a className="q-btn q-btn--small" href={`${NETWORK.explorer}/address/${address}`} target="_blank" rel="noopener">
                <ExternalLink size={16} aria-hidden="true" />
                Etherscan
              </a>
            )}
          </div>
          <p className="q-walletmenu__hint">To use another account, switch accounts in {w.walletName}; Quarters follows it.</p>
          <button className="q-linkbtn" onClick={() => { setOpen(false); void w.disconnect(); }}>
            <LogOut size={16} aria-hidden="true" />
            Disconnect this wallet
          </button>
        </div>
      )}
    </div>
  );
}

function NetworkNotice() {
  const w = useWallet();
  if (w.wrongNetwork) {
    return (
      <div className="q-notice q-notice--warn" role="status">
        <TriangleAlert size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>{w.walletName} is on another network. Quarters runs on {NETWORK.label}.</span>
        <button className="q-btn q-btn--small" onClick={w.switchNetwork}>Switch to {NETWORK.label}</button>
      </div>
    );
  }
  if (w.error) {
    return (
      <div className="q-notice q-notice--warn" role="alert">
        <TriangleAlert size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>{w.error}</span>
      </div>
    );
  }
  if (w.status !== "connected") {
    return (
      <div className="q-notice" role="status">
        <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>You're browsing read-only on {NETWORK.label}. Connect a wallet to see your leases and act on them.</span>
      </div>
    );
  }
  return null;
}
