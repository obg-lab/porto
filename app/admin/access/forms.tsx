"use client";

import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import Link from "next/link";
import { useRef } from "react";
import type { ActionResult } from "@/src/admin/panel";
import { createGroup, createResource, removeGroup, removeResource, renameGroup, updateResource } from "../actions";
import { Outcome, useAction, useFocusInvalid } from "../_components/outcome";

/** A form that sends its fields to an action and shows the answer next to them. */
function ActionForm<T>({ action, extra, submit, pendingLabel, cancel, children }: {
  action: (input: unknown) => Promise<ActionResult<T>>; extra?: Record<string, string>;
  submit: string; pendingLabel: string; cancel?: boolean;
  children: (errors: Record<string, string>) => React.ReactNode;
}) {
  const { result, pending, run } = useAction(action);
  const form = useRef<HTMLFormElement>(null);
  useFocusInvalid(form, result);
  return (
    <form ref={form} className="card form" noValidate onSubmit={(event) => {
      event.preventDefault();
      run({ ...extra, ...Object.fromEntries(new FormData(event.currentTarget)) });
    }}>
      {children(result?.status === "invalid" ? result.errors : {})}
      <Outcome result={result} />
      <p className="saved" role="status">{result?.status === "ok" ? "Alterações salvas." : ""}</p>
      <div className="actions">
        {cancel ? <Link className="button secondary" href="/admin/access">Cancelar</Link> : null}
        <button type="submit" className="button primary" disabled={pending}>{pending ? pendingLabel : submit}</button>
      </div>
    </form>
  );
}

function TextField({ name, label, error, hint, ...input }: {
  name: string; label: string; error?: string; hint?: string;
} & Omit<React.ComponentProps<typeof Input>, "name">) {
  return (
    <Field name={name} className="field" invalid={error ? true : undefined}>
      <FieldLabel>{label}</FieldLabel>
      <Input {...input} />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{error}</FieldError>
    </Field>
  );
}

const urlField = (error?: string, value?: string | null) => (
  <TextField name="url" label="Endereço (opcional)" type="url" maxLength={2048} error={error} defaultValue={value ?? ""}
    hint="Onde as pessoas abrem o recurso. Começa com https://." />
);

export function NewResourceForm({ mcpResource, apiTaken }: { mcpResource?: string; apiTaken: boolean }) {
  const api = mcpResource && !apiTaken;
  return (
    <ActionForm action={createResource} submit="Criar recurso" pendingLabel="Criando…" cancel>
      {(errors) => (
        <>
          <TextField name="name" label="Nome" maxLength={100} required error={errors.name} autoComplete="off" />
          <TextField name="key" label="Identificador" maxLength={64} required error={errors.key} autoComplete="off" spellCheck={false}
            hint="Os aplicativos recebem este texto para saber o que liberar. Não muda depois. Exemplo: lab-git." />
          {api ? (
            <label className="field">Tipo
              <select name="type" defaultValue="application" aria-invalid={errors.type ? true : undefined}>
                <option value="application">Aplicativo</option>
                <option value="api">API (servidor MCP)</option>
              </select>
              <span className="hint">Uma API usa o endereço do servidor MCP desta instalação: {mcpResource}</span>
              {errors.type ? <span data-slot="field-error">{errors.type}</span> : null}
            </label>
          ) : (
            <>
              <input type="hidden" name="type" value="application" />
              <p className="hint">
                Tipo: aplicativo. {apiTaken ? "O servidor MCP desta instalação já tem um recurso."
                  : "Recursos do tipo API só existem quando o operador configura um servidor MCP nesta instalação."}
              </p>
              {errors.type ? <p data-slot="field-error">{errors.type}</p> : null}
            </>
          )}
          {urlField(errors.url)}
        </>
      )}
    </ActionForm>
  );
}

export function ResourceForm({ id, name, url }: { id: string; name: string; url: string | null }) {
  return (
    <ActionForm action={updateResource} extra={{ resourceId: id }} submit="Salvar alterações" pendingLabel="Salvando…">
      {(errors) => (
        <>
          <TextField name="name" label="Nome" maxLength={100} required defaultValue={name} error={errors.name} />
          {urlField(errors.url, url)}
        </>
      )}
    </ActionForm>
  );
}

export function NewGroupForm() {
  return (
    <ActionForm action={createGroup} submit="Criar grupo de membros" pendingLabel="Criando…" cancel>
      {(errors) => <TextField name="name" label="Nome" maxLength={100} required error={errors.name} autoComplete="off" />}
    </ActionForm>
  );
}

export function GroupForm({ id, name }: { id: string; name: string }) {
  return (
    <ActionForm action={renameGroup} extra={{ memberGroupId: id }} submit="Salvar alterações" pendingLabel="Salvando…">
      {(errors) => <TextField name="name" label="Nome" maxLength={100} required defaultValue={name} error={errors.name} />}
    </ActionForm>
  );
}

function Delete<T>({ action, input, label, title, description }: {
  action: (input: unknown) => Promise<ActionResult<T>>; input: Record<string, string>;
  label: string; title: string; description: string;
}) {
  const { result, pending, run } = useAction(action);
  return (
    <section className="card" aria-label={label}>
      <Outcome result={result} />
      <AlertDialog>
        <AlertDialogTrigger className="button danger-outline" disabled={pending}>
          {pending ? "Excluindo…" : label}
        </AlertDialogTrigger>
        <AlertDialogBackdrop className="backdrop" />
        <AlertDialogContent className="dialog">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          <div className="actions">
            <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
            <AlertDialogClose className="button danger" onClick={() => run(input)}>{label}</AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export const DeleteResource = ({ id, name }: { id: string; name: string }) => (
  <Delete action={removeResource} input={{ resourceId: id }} label="Excluir recurso" title={`Excluir o recurso ${name}?`}
    description="Não há como desfazer. Um recurso com concessões ou aplicativos ligados não é excluído." />
);

export const DeleteGroup = ({ id, name }: { id: string; name: string }) => (
  <Delete action={removeGroup} input={{ memberGroupId: id }} label="Excluir grupo" title={`Excluir o grupo ${name}?`}
    description="Não há como desfazer. Um grupo com pessoas ou recursos não é excluído." />
);
