"use client";

import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import Link from "next/link";
import { useRef } from "react";
import type { ActionResult } from "@/src/admin/panel";
import { createPerson, invitePerson } from "../../actions";
import { Outcome, useAction, useFocusInvalid } from "../../_components/outcome";

type Roles = { value: string; label: string }[];

/** What both ways of adding a person share: the email, the role, and what happens on submit. */
function AddForm({ roles, action, submit, busy, name, password }: {
  roles: Roles; action: (input: unknown) => Promise<ActionResult<unknown>>; submit: string; busy: string;
  name?: boolean; password?: boolean;
}) {
  const { result, pending, run } = useAction(action);
  const form = useRef<HTMLFormElement>(null);
  useFocusInvalid(form, result);
  const errors: Record<string, string> = result?.status === "invalid" ? result.errors : {};

  return (
    <form ref={form} className="card form" onSubmit={(event) => {
      // Submitted by hand so that what was typed stays when the server rejects it.
      event.preventDefault();
      run(Object.fromEntries(new FormData(event.currentTarget)));
    }}>
      {name ? (
        <Field name="name" className="field" invalid={errors.name ? true : undefined}>
          <FieldLabel>Nome</FieldLabel>
          <Input maxLength={100} required autoComplete="off" />
          <FieldError>{errors.name}</FieldError>
        </Field>
      ) : null}
      <Field name="email" className="field" invalid={errors.email ? true : undefined}>
        <FieldLabel>E-mail</FieldLabel>
        <Input type="email" maxLength={254} required autoComplete="off" />
        <FieldError>{errors.email}</FieldError>
      </Field>
      {password ? (
        <Field name="password" className="field" invalid={errors.password ? true : undefined}>
          <FieldLabel>Senha temporária</FieldLabel>
          <PasswordInput className="password" autoComplete="new-password" required>
            <PasswordInputControl minLength={12} maxLength={128} />
            <PasswordInputToggle aria-label="Mostrar senha" />
          </PasswordInput>
          <FieldDescription>De 12 a 128 caracteres. Envie à pessoa por um canal seguro: o Porto não mostra a senha depois.</FieldDescription>
          <FieldError>{errors.password}</FieldError>
        </Field>
      ) : null}
      <label className="field">Papel administrativo
        <select name="group" defaultValue="member" aria-invalid={errors.group ? true : undefined}>
          {roles.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
        </select>
        <span className="hint">Um papel administrativo exige segundo fator no primeiro uso do painel. Ele não libera recursos.</span>
      </label>
      <Outcome result={result} />
      <div className="actions">
        <Link className="button secondary" href="/admin/members">Cancelar</Link>
        <button type="submit" className="button primary" disabled={pending}>{pending ? busy : submit}</button>
      </div>
    </form>
  );
}

export function InviteForm({ roles }: { roles: Roles }) {
  return <AddForm roles={roles} action={invitePerson} submit="Enviar convite" busy="Enviando…" />;
}

/** Only for an installation without email, which cannot send invitations. */
export function NewPersonForm({ roles }: { roles: Roles }) {
  return <AddForm roles={roles} action={createPerson} submit="Adicionar pessoa" busy="Adicionando…" name password />;
}
