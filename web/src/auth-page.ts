import * as api from "./api";
import type { User } from "./api";
import { logo } from "./icons";
import { el } from "./ui";

export interface AuthOpts {
  /** Show the "create account" option. */
  signup: boolean;
  /** No account exists yet: start on the sign-up form. */
  firstRun: boolean;
  notice?: string;
  onDone(user: User): void;
}

function input(type: string, name: string, autocomplete: AutoFill, max = 254): HTMLInputElement {
  const i = el("input");
  i.type = type;
  i.name = name;
  i.autocomplete = autocomplete;
  i.required = true;
  i.maxLength = max;
  i.spellcheck = false;
  return i;
}

function field(label: string, control: HTMLInputElement): HTMLElement {
  const row = el("label", "auth-field");
  row.append(el("span", undefined, label), control);
  return row;
}

export function renderAuth(host: HTMLElement, o: AuthOpts): void {
  let mode: "login" | "signup" = o.firstRun ? "signup" : "login";

  const draw = () => {
    host.replaceChildren();
    const wrap = el("div", "auth-wrap");
    const card = el("div", "auth-card");

    const brand = el("div", "auth-brand");
    brand.innerHTML = logo(36);
    brand.append(el("span", undefined, "Jacaranda"));

    const isSignup = mode === "signup";
    card.append(brand, el("h1", undefined, isSignup ? "Create your account" : "Sign in"));

    if (o.firstRun) {
      card.append(
        el("p", "auth-note", "No account exists yet. The first account you create will be able to use this editor."),
      );
    }
    if (o.notice) card.append(el("p", "auth-note", o.notice));

    const form = el("form", "auth-form");
    const name = input("text", "name", "name", 60);
    const email = input("email", "email", "username");
    const pw = input("password", "password", isSignup ? "new-password" : "current-password", 128);
    const pw2 = input("password", "confirm", "new-password", 128);
    if (isSignup) pw.minLength = 10;

    if (isSignup) form.append(field("Name", name));
    form.append(field("Email", email), field("Password", pw));
    if (isSignup) {
      form.append(field("Confirm password", pw2));
      form.append(el("p", "auth-hint", "At least 10 characters. A few random words make a good password."));
    }

    const err = el("div", "auth-error");
    err.setAttribute("role", "alert");
    const submit = el("button", "primary", isSignup ? "Create account" : "Sign in");
    submit.type = "submit";
    form.append(err, submit);

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      if (isSignup) {
        if (pw.value.length < 10) {
          err.textContent = "Use at least 10 characters for the password.";
          return;
        }
        if (pw.value !== pw2.value) {
          err.textContent = "The passwords don't match.";
          return;
        }
      }
      submit.disabled = true;
      try {
        const u = isSignup
          ? await api.signup(email.value.trim(), name.value.trim(), pw.value)
          : await api.login(email.value.trim(), pw.value);
        pw.value = "";
        pw2.value = "";
        o.onDone(u);
      } catch (e) {
        err.textContent = e instanceof Error ? e.message : String(e);
        pw.value = "";
        pw2.value = "";
      } finally {
        submit.disabled = false;
      }
    });
    card.append(form);

    if (o.signup && !o.firstRun) {
      const toggle = el("button", "auth-link", isSignup ? "I already have an account" : "Create an account");
      toggle.type = "button";
      toggle.addEventListener("click", () => {
        mode = isSignup ? "login" : "signup";
        draw();
      });
      card.append(toggle);
    }

    wrap.append(card);
    host.append(wrap);
    (isSignup ? name : email).focus();
  };

  draw();
}
