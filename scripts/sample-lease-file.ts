// Builds the sample lease's file (sprint 6): made-up names and a street for lease 0 on
// Sepolia, plus a one-page sample agreement PDF, written to app/public/samples. The
// output is deterministic, so its fingerprint is stable; `npm run sample:details`
// records that fingerprint on lease 0 (a Sepolia transaction from the landlord).
//
//   node --experimental-strip-types scripts/sample-lease-file.ts

import { writeFileSync } from "node:fs";
import { buildLeaseBundle, SEPOLIA, type LeaseDetails } from "../shared/src/index.ts";

const sample = SEPOLIA.sampleLease!;
const out = new URL("../app/public/samples/", import.meta.url);

/** A one-page PDF with plain text lines: enough to fingerprint and to open. */
function textPdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const body = lines
    .map((l, i) => `BT /F1 ${i === 0 ? 18 : 11} Tf 64 ${760 - i * 22 - (i ? 14 : 0)} Td (${esc(l)}) Tj ET`)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

const details: LeaseDetails = {
  version: 1,
  property: { street: "Kent Avenue", unit: "Apt 5C", city: "Williamsburg, Brooklyn, NY" },
  landlord: { name: "Dana Okafor", wallet: SEPOLIA.admin! },
  tenants: [
    { name: "Priya Nair", wallet: sample.tenants[0] },
    { name: "Jonah Weiss", wallet: sample.tenants[1] },
  ],
  mediator: { name: "Ruth Alvarez", wallet: sample.arbitrator },
  startDate: "2026-12-28",
  agreement: { url: `/samples/sepolia-lease-${sample.leaseId}-agreement.pdf`, fileName: "Sample lease agreement.pdf" },
};

const pdf = textPdf([
  "Sample lease agreement",
  "A made-up agreement for the Quarters class demo. Not a real lease.",
  "Apartment: Kent Avenue, Apt 5C, Williamsburg, Brooklyn, NY",
  "Landlord: Dana Okafor. Roommates: Priya Nair and Jonah Weiss. Mediator: Ruth Alvarez.",
  "Rent: $1,500.00 a month. Security deposit: $1,500.00, paid as two shares of $750.00.",
  "Move-in: December 28, 2026. The lease ends on December 13, 2027.",
  "Each roommate pays their own share into the lease contract on Sepolia.",
  "Deductions are itemized within 14 days of move-out; disputes go to the mediator.",
]);

const { file, hash } = await buildLeaseBundle({
  chainId: SEPOLIA.chainId,
  lease: sample.address,
  uploader: SEPOLIA.admin!,
  createdAt: Math.floor(Date.parse(sample.createdAt ?? "2026-12-13T18:51:37Z") / 1000),
  details,
  agreementPdf: pdf,
});

writeFileSync(new URL(`sepolia-lease-${sample.leaseId}-agreement.pdf`, out), pdf);
writeFileSync(new URL(`sepolia-lease-${sample.leaseId}.json`, out), JSON.stringify(file, null, 2) + "\n");
console.log(`lease file for lease ${sample.leaseId}: ${hash}`);
