// Create a lease (sprint 6, the landlord's first action from T5). The form checks the
// contract's rules before MetaMask opens: whole cents, a deposit of at most one month's
// rent, shares that add up, distinct wallets, dates in order. The street address, names
// and agreement go in the lease file, whose fingerprint is recorded on the new lease.

import { cloneElement, useMemo, useState, type FormEvent } from "react";
import { isAddress, getAddress } from "ethers";
import { Plus, Trash2, FileCheck2, Copy, Check, Download, ArrowRight } from "lucide-react";
import {
  parseUsd,
  formatUsd,
  CENT,
  sameAddress,
  shortAddress,
  buildLeaseBundle,
  detailsBytes,
  MAX_FILE_BYTES,
  type LeaseDetails,
  type LeaseFile,
} from "@quarters/shared";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { factoryAt, leaseAt, predictNextLease } from "./chain.ts";
import { explainError } from "./revert.ts";
import { saveLeaseFile, downloadLeaseFile } from "./lease-store.ts";
import { lockerOn, uploadBundle } from "./locker.ts";
import { endOfDay, isoDay, fmtDay } from "./format.ts";

interface Row {
  name: string;
  wallet: string;
  share: string;
}

export interface Form {
  street: string;
  unit: string;
  city: string;
  landlordName: string;
  rent: string;
  deposit: string;
  tenants: Row[];
  mediatorName: string;
  mediatorWallet: string;
  startDate: string;
  payBy: string;
  endDate: string;
  agreementUrl: string;
}

const MAX_TENANTS = 5;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function blankForm(): Form {
  const today = new Date();
  const payBy = addDays(today, 14);
  const start = new Date(payBy.getFullYear(), payBy.getMonth() + 1, 1);
  const end = new Date(start.getFullYear() + 1, start.getMonth(), 0);
  return {
    street: "",
    unit: "",
    city: "",
    landlordName: "",
    rent: "",
    deposit: "",
    tenants: [
      { name: "", wallet: "", share: "" },
      { name: "", wallet: "", share: "" },
    ],
    mediatorName: "",
    mediatorWallet: "",
    startDate: isoDay(start),
    payBy: isoDay(payBy),
    endDate: isoDay(end),
    agreementUrl: "",
  };
}

function money(text: string): bigint | null {
  try {
    return text.trim() ? parseUsd(text) : null;
  } catch {
    return null;
  }
}

export interface Problem {
  key: string; // the field it belongs to: "rent", "t0.wallet", "shares", "payBy", ...
  text: string;
}

/** Everything wrong with the form, field by field, in the order it appears; empty when MetaMask can open. */
export function problemsWith(f: Form, me: string | null, agreement: File | null, now = Date.now() / 1000): Problem[] {
  const out: Problem[] = [];
  const add = (key: string, text: string) => out.push({ key, text });
  if (!f.street.trim()) add("street", "Add the street address of the apartment.");
  if (!f.city.trim()) add("city", "Add the city.");
  if (!f.landlordName.trim()) add("landlordName", "Add your name as the landlord.");
  const rent = money(f.rent);
  const deposit = money(f.deposit);
  if (rent === null || rent === 0n) add("rent", f.rent.trim() ? "Write the rent in dollars and cents, like 2400 or 2400.50." : "Write the monthly rent.");
  if (deposit === null || deposit === 0n) add("deposit", f.deposit.trim() ? "Write the deposit in dollars and cents, like 2400." : "Write the deposit.");
  else if (rent && deposit > rent) add("deposit", `New York caps a deposit at one month's rent, so it can be at most ${formatUsd(rent)}.`);
  const seen = new Map<string, number>();
  let sum = 0n;
  f.tenants.forEach((t, i) => {
    const who = `Roommate ${i + 1}`;
    if (!t.name.trim()) add(`t${i}.name`, `${who} needs a name.`);
    const wallet = t.wallet.trim();
    if (!wallet) add(`t${i}.wallet`, `Add ${who.toLowerCase()}'s wallet address.`);
    else if (!isAddress(wallet)) add(`t${i}.wallet`, "That isn't a wallet address. It starts with 0x and has 40 more letters and digits.");
    else {
      const w = wallet.toLowerCase();
      if (seen.has(w)) add(`t${i}.wallet`, `This is roommate ${seen.get(w)! + 1}'s wallet too. Each roommate needs their own.`);
      else if (me && sameAddress(w, me)) add(`t${i}.wallet`, "This is your own wallet. The landlord can't also be a roommate.");
      seen.set(w, i);
    }
    const share = money(t.share);
    if (share === null || share === 0n) add(`t${i}.share`, t.share.trim() ? "Write the share in dollars and cents." : `Write ${who.toLowerCase()}'s share.`);
    else sum += share;
  });
  if (deposit && sum && sum !== deposit) {
    add("shares", sum > deposit
      ? `The shares add up to ${formatUsd(sum)}, which is ${formatUsd(sum - deposit)} more than the deposit.`
      : `The shares add up to ${formatUsd(sum)}, so ${formatUsd(deposit - sum)} of the deposit isn't assigned yet.`);
  }
  if (!f.mediatorName.trim()) add("mediatorName", "Name the mediator.");
  const mediator = f.mediatorWallet.trim();
  if (!mediator) add("mediatorWallet", "Add the mediator's wallet address.");
  else if (!isAddress(mediator)) add("mediatorWallet", "That isn't a wallet address. It starts with 0x and has 40 more letters and digits.");
  else if (me && sameAddress(mediator, me)) add("mediatorWallet", "This is your own wallet. The mediator must be someone other than you.");
  else if (seen.has(mediator.toLowerCase())) add("mediatorWallet", `This is roommate ${seen.get(mediator.toLowerCase())! + 1}'s wallet. The mediator can't also be a roommate.`);
  if (!f.startDate) add("startDate", "Add the move-in date.");
  if (!f.payBy) add("payBy", "Add the payment deadline.");
  else if (endOfDay(f.payBy) <= now) add("payBy", "The payment deadline must be after today.");
  else if (f.startDate && f.payBy > f.startDate) add("payBy", "Everyone should pay by the move-in date, so the lease has started before anyone moves in.");
  if (!f.endDate) add("endDate", "Add the date the lease ends.");
  else if (f.startDate && f.endDate <= f.startDate) add("endDate", "The lease must end after the move-in date.");
  else if (f.payBy && f.endDate <= f.payBy) add("endDate", "The lease must end after the payment deadline.");
  if (f.agreementUrl.trim() && !/^https:\/\//.test(f.agreementUrl.trim())) add("agreementUrl", "The link must start with https://.");
  if (agreement && agreement.size > MAX_FILE_BYTES) add("agreement", "The PDF is over 15 MB.");
  return out;
}

type Step =
  | { kind: "idle" }
  | { kind: "busy"; text: string }
  | { kind: "error"; text: string }
  | { kind: "done"; address: string; id: bigint; file: LeaseFile; hash: string; inLocker: boolean };

export function CreateLease() {
  const w = useWallet();
  const [f, setF] = useState<Form>(() => takePrefill() ?? blankForm());
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [agreement, setAgreement] = useState<File | null>(null);
  const [agreementError, setAgreementError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "idle" });

  const problems = useMemo(() => problemsWith(f, w.address, agreement), [f, w.address, agreement]);
  const err = (key: string) => (tried || touched.has(key) ? problems.find((p) => p.key === key)?.text : undefined);
  const touch = (e: React.FocusEvent) => {
    const k = (e.target as HTMLElement).dataset?.k;
    if (k && !touched.has(k)) setTouched((prev) => new Set(prev).add(k));
  };
  const sharesTouched = tried || touched.has("deposit") || f.tenants.some((_, i) => touched.has(`t${i}.share`));
  const sharesError = sharesTouched ? problems.find((p) => p.key === "shares")?.text : undefined;
  const deposit = money(f.deposit);
  const shares = f.tenants.map((t) => money(t.share) ?? 0n);
  const sum = shares.reduce((a, b) => a + b, 0n);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setF((prev) => ({ ...prev, [key]: value }));
  const setRow = (i: number, patch: Partial<Row>) =>
    setF((prev) => ({ ...prev, tenants: prev.tenants.map((t, n) => (n === i ? { ...t, ...patch } : t)) }));

  const splitEvenly = () => {
    if (!deposit) return;
    const n = BigInt(f.tenants.length);
    const cents = deposit / CENT;
    const each = cents / n;
    const extra = cents - each * n; // the first roommates take the leftover cents
    setF((prev) => ({
      ...prev,
      tenants: prev.tenants.map((t, i) => ({ ...t, share: formatUsd((each + (BigInt(i) < extra ? 1n : 0n)) * CENT).slice(1).replace(/,/g, "") })),
    }));
  };

  const pickAgreement = async (file: File | null) => {
    setAgreementError(null);
    if (!file) return setAgreement(null);
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (new TextDecoder().decode(head) !== "%PDF-") {
      setAgreement(null);
      setAgreementError("That file isn't a PDF. Export the signed lease as a PDF and choose it again.");
      return;
    }
    setAgreement(file);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problems.length || !w.address) return;
    try {
      const me = w.address;
      const details: LeaseDetails = {
        version: 1,
        property: { street: f.street, unit: f.unit, city: f.city },
        landlord: { name: f.landlordName, wallet: me },
        tenants: f.tenants.map((t) => ({ name: t.name, wallet: t.wallet.trim() })),
        mediator: { name: f.mediatorName, wallet: f.mediatorWallet.trim() },
        startDate: f.startDate,
        agreement: { url: f.agreementUrl, fileName: agreement?.name ?? "" },
      };
      const pdf = agreement ? new Uint8Array(await agreement.arrayBuffer()) : undefined;
      const createdAt = Math.floor(Date.now() / 1000);
      setStep({ kind: "busy", text: "Preparing the lease file…" });
      const predicted = await predictNextLease(w.reader);
      let bundle = await buildLeaseBundle({ chainId: NETWORK.chainId, lease: predicted, uploader: me, createdAt, details, agreementPdf: pdf });
      // The lease file goes to the locker first (held as pending until the lease records it),
      // so roommates can read it as soon as the lease exists. Not fatal: the download remains.
      const files = (b: typeof bundle) => [
        { path: "lease/details.json", bytes: detailsBytes(b.file.details) },
        ...(pdf ? [{ path: "lease/agreement.pdf", bytes: pdf }] : []),
      ];
      let inLocker = false;
      if (lockerOn) {
        try {
          await uploadBundle(w, bundle.file.manifest, files(bundle), (text) => setStep({ kind: "busy", text: `Saving the lease file to the evidence locker. ${text}` }));
          inLocker = true;
        } catch (err) {
          console.warn("locker upload failed", err);
        }
      }

      setStep({ kind: "busy", text: "Confirm the new lease in MetaMask…" });
      const signer = await w.signer();
      const factory = factoryAt(signer);
      const tx = await factory.createLease({
        monthlyRent: parseUsd(f.rent),
        depositTotal: parseUsd(f.deposit),
        tenants: f.tenants.map((t) => getAddress(t.wallet.trim())),
        shares: f.tenants.map((t) => parseUsd(t.share)),
        arbitrator: getAddress(f.mediatorWallet.trim()),
        fundingDeadline: endOfDay(f.payBy),
        leaseEnd: endOfDay(f.endDate),
        moveInReportHash: bundle.hash,
        moveInReportURI: "",
      });
      setStep({ kind: "busy", text: `Waiting for ${NETWORK.label} to record the lease…` });
      const receipt = await tx.wait();
      let created: { address: string; id: bigint } | null = null;
      for (const log of receipt.logs) {
        const parsed = factory.interface.parseLog(log);
        if (parsed?.name === "LeaseCreated") created = { address: parsed.args.lease, id: parsed.args.leaseId };
      }
      if (!created) throw new Error("The lease was sent but its address couldn't be read. Open My leases to find it.");
      const { address, id } = created;

      // Another lease landed first, so the file names the wrong address: record a corrected one.
      if (!sameAddress(address, predicted)) {
        bundle = await buildLeaseBundle({ chainId: NETWORK.chainId, lease: address, uploader: me, createdAt, details, agreementPdf: pdf });
        if (lockerOn) {
          try {
            await uploadBundle(w, bundle.file.manifest, files(bundle));
            inLocker = true;
          } catch {
            inLocker = false;
          }
        }
        setStep({ kind: "busy", text: "One more signature: recording the lease file on the new lease…" });
        await (await leaseAt(address, signer).setMoveInReport(bundle.hash, "")).wait();
      }
      saveLeaseFile(address, bundle.file);
      setStep({ kind: "done", address, id, file: bundle.file, hash: bundle.hash, inLocker });
      window.scrollTo({ top: 0 });
    } catch (err) {
      setStep({ kind: "error", text: explainError(err) });
    }
  };

  if (step.kind === "done") return <Created {...step} />;

  return (
    <form className="q-create" onSubmit={submit} onBlur={touch} noValidate>
      <header className="q-create__head">
        <p className="q-eyebrow">For landlords</p>
        <h1>Create a lease for your roommates</h1>
        <p>
          Set the rent, the deposit and each roommate's share. The amounts, wallets and dates go on the lease contract. The
          address, names and agreement stay private in the lease file, and only its fingerprint is recorded.
        </p>
        <p className="q-create__aside">Renting rather than letting? Your landlord creates the lease. <a href="/start/#roommate">Find the lease they sent you</a>.</p>
      </header>

      <Review form={f} agreement={agreement} problems={problems} showProblems={tried && problems.length > 0} step={step} />

      <div className="q-create__form">
      <fieldset className="q-card q-fields">
        <legend>The apartment</legend>
        <Field label="Street address" className="span-2" error={err("street")}>
          <input data-k="street" value={f.street} onChange={(e) => set("street", e.target.value)} autoComplete="address-line1" placeholder="Bedford Avenue" />
        </Field>
        <Field label="Apartment or unit">
          <input data-k="unit" value={f.unit} onChange={(e) => set("unit", e.target.value)} autoComplete="address-line2" placeholder="Apt 3R" />
        </Field>
        <Field label="City, state and ZIP" className="span-3" error={err("city")}>
          <input data-k="city" value={f.city} onChange={(e) => set("city", e.target.value)} autoComplete="address-level2" placeholder="Brooklyn, NY 11211" />
        </Field>
      </fieldset>

      <fieldset className="q-card q-fields">
        <legend>You, the landlord</legend>
        <p className="q-card__lead span-3">
          Your name goes in the lease file with the roommates' names, so everyone on the lease sees who they rent from. Your
          wallet is the one you sign with, and it becomes the lease's landlord on the chain.
        </p>
        <Field label="Your name" error={err("landlordName")}>
          <input data-k="landlordName" value={f.landlordName} onChange={(e) => set("landlordName", e.target.value)} autoComplete="name" />
        </Field>
        <div className="q-field span-2">
          <span className="q-field__label">Your wallet</span>
          {w.address ? (
            <span className="q-walletfield"><img src="/img/icons/metamask.svg" alt="" width="18" height="17" /><code>{w.address}</code></span>
          ) : (
            <button type="button" className="q-btn q-btn--small q-walletfield__connect" onClick={w.connect}>Connect a wallet</button>
          )}
        </div>
      </fieldset>

      <fieldset className="q-card q-fields">
        <legend>Rent and deposit</legend>
        <Field label="Monthly rent" hint="In test dollars (test USDC) on Sepolia" error={err("rent")}>
          <MoneyInput k="rent" value={f.rent} onChange={(v) => set("rent", v)} />
        </Field>
        <Field label="Security deposit" hint="At most one month's rent" error={err("deposit")}>
          <MoneyInput k="deposit" value={f.deposit} onChange={(v) => set("deposit", v)} />
        </Field>
      </fieldset>

      <fieldset className="q-card">
        <legend>Roommates and their shares</legend>
        <p className="q-card__lead">Each roommate pays their own share from their own wallet. The shares must add up to the deposit.</p>
        <ol className="q-rows">
          {f.tenants.map((t, i) => (
            <li key={i} className="q-row">
              <span className="q-row__n" aria-hidden="true">{i + 1}</span>
              <Field label={`Roommate ${i + 1}'s name`} error={err(`t${i}.name`)}>
                <input data-k={`t${i}.name`} value={t.name} onChange={(e) => setRow(i, { name: e.target.value })} />
              </Field>
              <Field label="Wallet address" error={err(`t${i}.wallet`)}>
                <input data-k={`t${i}.wallet`} className="q-mono" value={t.wallet} onChange={(e) => setRow(i, { wallet: e.target.value })} placeholder="0x…" spellCheck={false} autoComplete="off" />
              </Field>
              <Field label="Share" error={err(`t${i}.share`)}>
                <MoneyInput k={`t${i}.share`} value={t.share} onChange={(v) => setRow(i, { share: v })} />
              </Field>
              <button
                type="button"
                className="q-iconbtn"
                aria-label={`Remove roommate ${i + 1}`}
                disabled={f.tenants.length === 1}
                onClick={() => setF((prev) => ({ ...prev, tenants: prev.tenants.filter((_, n) => n !== i) }))}
              >
                <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
        <div className="q-rows__foot">
          <button
            type="button"
            className="q-btn q-btn--small"
            disabled={f.tenants.length >= MAX_TENANTS}
            onClick={() => setF((prev) => ({ ...prev, tenants: [...prev.tenants, { name: "", wallet: "", share: "" }] }))}
          >
            <Plus size={16} aria-hidden="true" />
            Add a roommate
          </button>
          <button type="button" className="q-btn q-btn--small" disabled={!deposit} onClick={splitEvenly}>
            Split the deposit evenly
          </button>
          <p className={deposit && sum !== deposit ? "q-sum is-off" : "q-sum"} aria-live="polite">
            {formatUsd(sum)} of {deposit ? formatUsd(deposit) : "the deposit"} assigned
          </p>
        </div>
        {sharesError && <p className="q-err" role="alert">{sharesError}</p>}
        {deposit !== null && deposit > 0n && sum > 0n && (
          <div className="q-sharebar" aria-hidden="true">
            {shares.map((s, i) => (
              <span key={i} className="q-sharebar__seg is-open" style={{ flex: Number(s / CENT) || 1 }} />
            ))}
            {sum < deposit && <span className="q-sharebar__seg is-gap" style={{ flex: Number((deposit - sum) / CENT) }} />}
          </div>
        )}
      </fieldset>

      <fieldset className="q-card q-fields">
        <legend>The mediator</legend>
        <p className="q-card__lead span-3">
          One person you and the roommates trust, such as a building manager or a lawyer. They only step in if a roommate
          disputes a charge, and they must be someone other than you and the roommates. Roommates see who you named before
          they pay, and paying a share means accepting them. If the mediator doesn't decide a dispute within 30 days, the
          disputed amount goes back to the roommate.
        </p>
        <Field label="Mediator's name" error={err("mediatorName")}>
          <input data-k="mediatorName" value={f.mediatorName} onChange={(e) => set("mediatorName", e.target.value)} />
        </Field>
        <Field label="Mediator's wallet address" className="span-2" error={err("mediatorWallet")}>
          <input data-k="mediatorWallet" className="q-mono" value={f.mediatorWallet} onChange={(e) => set("mediatorWallet", e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </Field>
      </fieldset>

      <fieldset className="q-card q-fields">
        <legend>Dates</legend>
        <Field label="Move-in date" error={err("startDate")}>
          <input data-k="startDate" type="date" value={f.startDate} onChange={(e) => set("startDate", e.target.value)} />
        </Field>
        <Field label="Everyone pays by" hint="On or before move-in. If a share is still missing then, everyone who paid gets it all back" error={err("payBy")}>
          <input data-k="payBy" type="date" value={f.payBy} onChange={(e) => set("payBy", e.target.value)} />
        </Field>
        <Field label="Lease ends" error={err("endDate")}>
          <input data-k="endDate" type="date" value={f.endDate} onChange={(e) => set("endDate", e.target.value)} />
        </Field>
      </fieldset>

      <fieldset className="q-card q-fields">
        <legend>The signed agreement</legend>
        <p className="q-card__lead span-3">
          Link the signed lease, for example in DocuSign, and attach the PDF if you have it. Quarters fingerprints the PDF, so
          anyone on the lease can later check that their copy is the one you signed.
        </p>
        <Field label="Link to the signed agreement" hint="Optional" className="span-2" error={err("agreementUrl")}>
          <input data-k="agreementUrl" type="url" value={f.agreementUrl} onChange={(e) => set("agreementUrl", e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Signed PDF" hint="Optional, up to 15 MB">
          <input type="file" accept="application/pdf" onChange={(e) => void pickAgreement(e.target.files?.[0] ?? null)} />
        </Field>
        {agreement && (
          <p className="q-ok-line span-3">
            <FileCheck2 size={16} aria-hidden="true" />
            {agreement.name} will be fingerprinted with the lease file.
          </p>
        )}
        {agreementError && <p className="q-err span-3" role="alert">{agreementError}</p>}
        {err("agreement") && <p className="q-err span-3" role="alert">{err("agreement")}</p>}
      </fieldset>

      <div className="q-create__foot">
        <p>
          {problems.length === 0
            ? "Everything is filled in. Check the summary, then sign."
            : `${problems.length} thing${problems.length === 1 ? "" : "s"} left to fill in or fix.`}
        </p>
        <SignButton step={step} />
      </div>

      </div>
    </form>
  );
}

function Field(props: { label: string; hint?: string; className?: string; error?: string; children: React.ReactElement<Record<string, unknown>> }) {
  const child = props.error ? cloneElement(props.children, { "aria-invalid": true }) : props.children;
  return (
    <label className={`q-field ${props.error ? "has-error" : ""} ${props.className ?? ""}`}>
      <span className="q-field__label">{props.label}</span>
      {child}
      {props.error ? <span className="q-field__err">{props.error}</span> : props.hint && <span className="q-field__hint">{props.hint}</span>}
    </label>
  );
}

function MoneyInput({ value, onChange, k, ...rest }: { value: string; onChange(v: string): void; k: string; "aria-invalid"?: boolean }) {
  return (
    <span className="q-money">
      <span aria-hidden="true">$</span>
      <input data-k={k} aria-invalid={rest["aria-invalid"]} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder="0.00" autoComplete="off" />
    </span>
  );
}

function Created({ address, id, file, hash, inLocker }: { address: string; id: bigint; file: LeaseFile; hash: string; inLocker: boolean }) {
  const link = `${location.origin}/app/?lease=${address}`;
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (what: string, text: string) => {
    await navigator.clipboard?.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(null), 1500);
  };
  const p = file.details.property;
  return (
    <section className="q-card q-created">
      <img src="/img/3d/check.webp" alt="" width="88" height="88" />
      <h1>The lease for {[p.street, p.unit].filter(Boolean).join(", ")} is created</h1>
      <p>
        It is lease {id.toString()} on {NETWORK.label}. Send each roommate the link and the lease file. They connect their
        wallet and pay their own share before the payment deadline.
      </p>
      <div className="q-created__item">
        <p className="q-created__label">1. The lease link</p>
        <div className="q-copyrow">
          <code>{link}</code>
          <button className="q-btn q-btn--small" onClick={() => copy("link", link)}>
            {copied === "link" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            {copied === "link" ? "Copied" : "Copy link"}
          </button>
        </div>
      </div>
      <div className="q-created__item">
        <p className="q-created__label">2. The lease file, with the address, names and agreement</p>
        <p className="q-muted q-small">
          {inLocker
            ? "It is saved in the evidence locker, so roommates see these details when they sign in with their wallet. A copy to keep is below."
            : "The evidence locker couldn't be reached, so send roommates this file; they open it in Quarters to see those details."}{" "}
          Its fingerprint <code title={hash}>{hash.slice(0, 10)}…{hash.slice(-6)}</code> is recorded on the lease, so anyone can check nobody changed it.
        </p>
        <div className="q-created__actions">
          <button className="q-btn q-btn--small" onClick={() => downloadLeaseFile(address, file)}>
            <Download size={16} aria-hidden="true" />
            Download the lease file
          </button>
          <button className="q-btn q-btn--small" onClick={() => copy("hash", hash)}>
            {copied === "hash" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            {copied === "hash" ? "Copied" : "Copy the fingerprint"}
          </button>
        </div>
      </div>
      <a className="q-btn q-btn--primary" href={`/app/?lease=${address}`}>
        Open the lease
        <ArrowRight size={18} aria-hidden="true" />
      </a>
    </section>
  );
}

/** "Before you sign": what goes on the lease, live as the form fills, with the problems and the button. */
function Review({ form: f, agreement, problems, showProblems, step }: { form: Form; agreement: File | null; problems: Problem[]; showProblems: boolean; step: Step }) {
  const w = useWallet();
  const deposit = money(f.deposit);
  const rent = money(f.rent);
  const names = f.tenants.map((t) => t.name.trim()).filter(Boolean);
  return (
    <aside className="q-card q-review" aria-labelledby="review-h">
      <h2 id="review-h">Before you sign</h2>
      <dl className="q-review__list">
        <div><dt>Apartment</dt><dd>{[f.street, f.unit, f.city].filter((x) => x.trim()).join(", ") || "Not set"}</dd></div>
        <div><dt>Landlord</dt><dd>{f.landlordName.trim() || "Your name"}{w.address && <code> · {shortAddress(w.address)}</code>}</dd></div>
        <div><dt>Rent and deposit</dt><dd className={problems.some((p) => p.key === "deposit" && deposit) ? "is-off" : undefined}>{rent ? `${formatUsd(rent)} a month` : "Rent not set"} · {deposit ? `${formatUsd(deposit)} deposit` : "deposit not set"}</dd></div>
        <div><dt>Roommates</dt><dd>{names.length ? names.join(", ") : "None named yet"}{names.length && names.length < f.tenants.length ? ` + ${f.tenants.length - names.length} unnamed` : ""}</dd></div>
        <div><dt>Mediator</dt><dd>{f.mediatorName.trim() || "Not named"}</dd></div>
        <div><dt>Payment deadline</dt><dd className={problems.some((p) => p.key === "payBy") ? "is-off" : undefined}>{fmtDay(f.payBy)}</dd></div>
        <div><dt>Lease period</dt><dd className={problems.some((p) => p.key === "endDate") ? "is-off" : undefined}>{fmtDay(f.startDate)} to {fmtDay(f.endDate)}</dd></div>
        <div><dt>Agreement</dt><dd>{agreement ? agreement.name : f.agreementUrl.trim() ? "Linked" : "None attached"}</dd></div>
      </dl>
      <p className="q-muted q-small">
        The amounts, wallets and dates can't be changed once the lease is created. MetaMask asks you to confirm and pay a small
        network fee in Sepolia ETH. Afterwards you download the lease file to send each roommate with the lease link.
      </p>
      {showProblems && (
        <div className="q-problems" role="alert">
          <p>Fix {problems.length === 1 ? "this" : `these ${problems.length} things`} before creating the lease:</p>
          <ul>{problems.map((p) => <li key={p.key + p.text}>{p.text}</li>)}</ul>
        </div>
      )}
      {step.kind === "error" && <p className="q-err" role="alert">{step.text}</p>}
      {step.kind === "busy" && <p className="q-busy" role="status">{step.text}</p>}
      <div className="q-review__actions"><SignButton step={step} /></div>
    </aside>
  );
}

/** The one button that signs: connect, switch network, or create. */
function SignButton({ step }: { step: Step }) {
  const w = useWallet();
  const busy = step.kind === "busy";
  if (w.status !== "connected") return <button type="button" className="q-btn q-btn--primary" onClick={w.connect}>Connect a wallet to sign</button>;
  if (w.wrongNetwork) return <button type="button" className="q-btn q-btn--primary" onClick={w.switchNetwork}>Switch to {NETWORK.label}</button>;
  return <button type="submit" className="q-btn q-btn--primary" disabled={busy}>{busy ? "Working…" : "Create the lease"}</button>;
}

const PREFILL = "quarters:prefill";

/** Fill the form from a lease that was called off, so the landlord can start again (lease page). */
export function prefillCreate(file: LeaseFile, terms: { monthlyRent: bigint; depositTotal: bigint }, shares: bigint[]) {
  const d = file.details;
  const usd = (n: bigint) => formatUsd(n).slice(1).replace(/,/g, "");
  const form: Partial<Form> = {
    street: d.property.street,
    unit: d.property.unit,
    city: d.property.city,
    landlordName: d.landlord.name,
    rent: usd(terms.monthlyRent),
    deposit: usd(terms.depositTotal),
    tenants: d.tenants.map((t, i) => ({ name: t.name, wallet: t.wallet, share: shares[i] !== undefined ? usd(shares[i]) : "" })),
    mediatorName: d.mediator.name,
    mediatorWallet: d.mediator.wallet,
    agreementUrl: d.agreement.url.startsWith("https://") ? d.agreement.url : "",
  };
  sessionStorage.setItem(PREFILL, JSON.stringify(form));
}

function takePrefill(): Form | null {
  const text = sessionStorage.getItem(PREFILL);
  if (!text) return null;
  sessionStorage.removeItem(PREFILL);
  try {
    return { ...blankForm(), ...(JSON.parse(text) as Partial<Form>) };
  } catch {
    return null;
  }
}
