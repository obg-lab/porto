"use client";

import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import Link from "next/link";
import { useRef } from "react";
import { createPerson } from "../../actions";
import { Outcome, useAction, useFocusInvalid } from "../../_components/outcome";

export function NewPersonForm({ roles }: { roles: { value: string; label: string }[] }) {
  const { result, pending, run } = useAction(createPerson);
  const form = useRef<HTMLFormElement>(null);
  useFocusInvalid(form, result);
  const errors = result?.status === "invalid" ? result.errors : {};

  return (
    <form ref={form} className="card form" onSubmit={(event) => {
      // Submitted by hand so that what was typed stays when the server rejects it.
      event.preventDefault();
      run(Object.fromEntries(new FormData(event.currentTarget)));
    }}>
      <Field name="name" className="field" invalid={errors.name ? true : undefined}>
        <FieldLabel>Nome</FieldLabel>
        <Input maxLength={100} required autoComplete="off" />
        <FieldError>{errors.name}</FieldError>
      </Field>
      <Field name="email" className="field" invalid={errors.email ? true : undefined}>
        <FieldLabel>E-mail</FieldLabel>
        <Input type="email" maxLength={254} required autoComplete="off" />
        <FieldError>{errors.email}</FieldError>
      </Field>
      <Field name="password" className="field" invalid={errors.password ? true : undefined}>
        <FieldLabel>Senha temporária</FieldLabel>
        <PasswordInput className="password" autoComplete="new-password" required>
          <PasswordInputControl minLength={12} maxLength={128} />
          <PasswordInputToggle aria-label="Mostrar senha" />
        </PasswordInput>
        <FieldDescription>De 12 a 128 caracteres. Envie à pessoa por um canal seguro: o Porto não envia e-mail nem mostra a senha depois.</FieldDescription>
        <FieldError>{errors.password}</FieldError>
      </Field>
      <label className="field">Papel administrativo
        <select name="group" defaultValue="member" aria-invalid={errors.group ? true : undefined}>
          {roles.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
        </select>
        <span className="hint">Um papel administrativo exige segundo fator no primeiro uso do painel. Ele não libera recursos.</span>
      </label>
      <Outcome result={result} />
      <div className="actions">
        <Link className="button secondary" href="/admin/members">Cancelar</Link>
        <button type="submit" className="button primary" disabled={pending}>{pending ? "Adicionando…" : "Adicionar pessoa"}</button>
      </div>
    </form>
  );
}
