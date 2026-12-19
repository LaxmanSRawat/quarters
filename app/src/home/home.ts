// Homepage and its two side pages: the "find your lease" form, the section rail
// (a dot per section, the lime dot is where you are on the page) and back to top.

import { hrefForInput } from "../app/route.ts";

function wireOpenForm() {
  const form = document.querySelector<HTMLFormElement>("[data-open-lease]");
  if (!form) return;
  const input = form.querySelector("input")!;
  const err = form.querySelector<HTMLElement>(".q-open__err")!;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const href = hrefForInput(input.value);
    if (!href) {
      err.textContent = "Paste the lease link your landlord sent, the lease address (0x and 40 characters) or its fingerprint (0x and 64 characters).";
      err.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    err.hidden = true;
    input.removeAttribute("aria-invalid");
    window.location.href = href;
  });
  input.addEventListener("input", () => {
    if (!err.hidden && hrefForInput(input.value)) {
      err.hidden = true;
      input.removeAttribute("aria-invalid");
    }
  });
}

function wireRail() {
  const rail = document.querySelector<HTMLElement>(".q-rail");
  if (!rail) return;
  const links = [...rail.querySelectorAll<HTMLAnchorElement>("a[href^='#']")];
  const targets = links.map((a) => document.getElementById(a.hash.slice(1)));
  if (targets.some((t) => !t)) return;
  rail.hidden = false;
  const here = rail.querySelector<HTMLElement>(".q-rail__here")!;
  const top = (el: HTMLElement) => el.getBoundingClientRect().top + window.scrollY;
  let marks: number[] = [];
  // Each dot sits where the page has scrolled when its section reaches the top, so the
  // lime dot passes over a section's dot exactly as that section arrives.
  const place = () => {
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    marks = targets.map((t) => Math.min(1, Math.max(0, (t!.id === "top" ? 0 : top(t!)) / max)));
    links.forEach((a, i) => a.parentElement!.style.setProperty("--at", `${marks[i] * 100}%`));
    update();
  };
  const update = () => {
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const p = Math.min(1, Math.max(0, window.scrollY / max));
    here.style.setProperty("--here", `${p * 100}%`);
    const middle = window.scrollY + window.innerHeight / 2;
    let current = 0;
    targets.forEach((t, i) => {
      if (top(t!) <= middle) current = i;
    });
    links.forEach((a, i) => (i === current ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
  };
  place();
  addEventListener("scroll", update, { passive: true });
  addEventListener("resize", place);
  addEventListener("load", place);
  new ResizeObserver(place).observe(document.body);
}

function wireToTop() {
  const btn = document.querySelector<HTMLAnchorElement>(".q-totop");
  if (!btn) return;
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  });
}

wireOpenForm();
wireRail();
wireToTop();
