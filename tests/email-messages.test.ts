import assert from "node:assert/strict";
import { test } from "node:test";
import { composeEmail, type EmailMessage } from "../src/email/messages";

const site = { origin: "https://porto.example.test", community: "Casa do Código Aberto" };
const linked = [
  { kind: "invitation", subject: "Convite para Casa do Código Aberto", says: /um convite/, expires: "7 dias" },
  { kind: "email_verification", subject: "Confirme seu e-mail em Casa do Código Aberto", says: /confirmar/i, expires: "24 horas" },
  { kind: "password_recovery", subject: "Redefinição de senha em Casa do Código Aberto", says: /nova senha/, expires: "60 minutos" },
] as const;

test("messages with a link put it, its lifetime and the community in both versions", () => {
  for (const { kind, subject, says, expires } of linked) {
    const email = composeEmail({ kind, path: "/link/confirm?token=abc-123_x" }, site);
    assert.ok(email);
    assert.equal(email.subject, subject);
    const url = "https://porto.example.test/link/confirm?token=abc-123_x";
    for (const body of [email.text, email.html]) {
      assert.match(body, says);
      assert.ok(body.includes(expires), kind);
      assert.ok(body.includes("Casa do Código Aberto"));
    }
    assert.ok(email.text.includes(`\n${url}\n`));
    assert.ok(email.html.includes(`<a href="${url}">`));
    assert.match(email.html, /^<!doctype html><html lang="pt-BR">/);
  }
});

test("notices carry no link", () => {
  for (const [kind, subject] of [
    ["password_changed", "Sua senha foi alterada em Casa do Código Aberto"],
    ["email_changed", "O e-mail da sua conta foi alterado em Casa do Código Aberto"],
  ] as const) {
    const email = composeEmail({ kind }, site);
    assert.ok(email);
    assert.equal(email.subject, subject);
    for (const body of [email.text, email.html]) {
      assert.match(body, /administração/);
      assert.doesNotMatch(body, /https?:|<a |porto\.example/);
    }
  }
});

test("every value is escaped in HTML and the subject stays on one line", () => {
  const community = `<img src=x onerror="a('b')">&\r\nBcc: x@example.test`;
  const email = composeEmail({ kind: "invitation", path: "/invite?a=1&b=2" }, { ...site, community });
  assert.ok(email);
  assert.doesNotMatch(email.html, /<img|onerror="|\('b'\)/);
  assert.ok(email.html.includes("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;"));
  assert.ok(email.html.includes('href="https://porto.example.test/invite?a=1&amp;b=2"'));
  assert.doesNotMatch(email.subject, /[\r\n]/);
  // A quote in the path is percent-encoded by URL, so it cannot leave the attribute.
  const quoted = composeEmail({ kind: "invitation", path: `/invite?t="><script>` }, site);
  assert.doesNotMatch(quoted!.html, /<script/);
});

test("a link never leaves the configured origin", () => {
  for (const path of [
    "https://evil.example.test/x", "//evil.example.test/x", "/\\evil.example.test", "/\t/evil.example.test",
    "invite", "", "/invite token",
  ]) {
    assert.equal(composeEmail({ kind: "password_recovery", path } as EmailMessage, site), undefined, JSON.stringify(path));
  }
});
