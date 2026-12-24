"use client";

import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useRef, useState } from "react";
import type { MemberDetail } from "@/src/admin/panel";
import { removePerson, resetSecondFactor, sendVerification, updatePerson } from "../../actions";
import { EmailNotConfigured } from "../../_components/email-not-configured";
import { CheckIcon, MinusIcon, PlusIcon } from "../../_components/icons";
import { Outcome, useAction, useFocusInvalid } from "../../_components/outcome";
import { ChangeReview } from "../../_components/review";
import { useReview } from "../../_components/use-review";

type Person = MemberDetail["person"];

/** Shown while the address is unverified. `missing` names the setting that keeps email from being sent. */
export function EmailVerification({ person, missing }: { person: Person; missing: string | null }) {
  const { result, pending, run } = useAction(sendVerification);
  return (
    <section className="card" aria-labelledby="verification-title">
      <h2 id="verification-title">Confirmação do e-mail</h2>
      <p>O endereço {person.email} ainda não foi confirmado. Sem a confirmação, a pessoa não consegue recuperar a senha por e-mail.</p>
      {missing ? (
        <EmailNotConfigured variable={missing}>Até lá, o Porto não envia o link de verificação.</EmailNotConfigured>
      ) : (
        <>
          <Outcome result={result} />
          {result?.status === "ok" ? (
            result.data.delivery === "sent"
              ? <p className="notice success" role="status">Link enviado para {person.email}. Ele vale por 24 horas.</p>
              : <p className="notice warning" role="alert">O e-mail não saiu. Tente enviar de novo. Se continuar falhando, peça ao operador para conferir o envio de e-mail.</p>
          ) : null}
          <button type="button" className="button secondary" disabled={pending} onClick={() => run({ userId: person.id })}>
            {pending ? "Enviando…" : "Enviar link de verificação"}
          </button>
        </>
      )}
    </section>
  );
}

export function Groups({ person, groups, otherGroups }: {
  person: Person; groups: MemberDetail["groups"]; otherGroups: MemberDetail["otherGroups"];
}) {
  const { open, start, close, heading } = useReview();
  return (
    <section className="card" aria-labelledby="groups-title">
      <h2 id="groups-title" ref={heading} tabIndex={-1}>Grupos de membros</h2>
      {groups.length ? (
        <ul className="chips">
          {groups.map((group) => (
            <li key={group.id}>
              <span>{group.name}</span>
              <button type="button" className="button secondary small" aria-label={`Remover do grupo ${group.name}`}
                onClick={() => start({ kind: "leave", memberGroupId: group.id, userId: person.id }, `Remover ${person.name} do grupo ${group.name}`)}>
                Remover
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="muted">{person.name} não participa de nenhum grupo.</p>}
      {otherGroups.length ? (
        <form className="inline-form" onSubmit={(event) => {
          event.preventDefault();
          const id = String(new FormData(event.currentTarget).get("group"));
          const group = otherGroups.find((candidate) => candidate.id === id);
          if (group) start({ kind: "join", memberGroupId: id, userId: person.id }, `Adicionar ${person.name} ao grupo ${group.name}`);
        }}>
          <label className="field">Adicionar ao grupo
            <select name="group" required defaultValue="">
              <option value="" disabled>Escolha um grupo</option>
              {otherGroups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
          </label>
          <button type="submit" className="button secondary">Revisar impacto</button>
        </form>
      ) : !groups.length ? <p className="muted">Nenhum grupo de membros foi criado ainda.</p> : null}
      {open ? <ChangeReview key={open.key} change={open.change} title={open.title} onClose={() => close()} /> : null}
    </section>
  );
}

export function Access({ person, access }: { person: Person; access: MemberDetail["access"] }) {
  const { open, start, close, heading } = useReview();
  const [granting, setGranting] = useState(false);
  const grantButton = useRef<HTMLButtonElement>(null);
  const grantable = access.filter((entry) => !entry.directGrantId);
  return (
    <section className="card" aria-labelledby="access-title">
      <div className="card-head">
        <h2 id="access-title" ref={heading} tabIndex={-1}>Acessos efetivos</h2>
        {grantable.length ? (
          <button ref={grantButton} type="button" className="button secondary" aria-expanded={granting}
            onClick={() => setGranting(!granting)}>
            <PlusIcon /> Conceder acesso manual
          </button>
        ) : null}
      </div>
      {granting && grantable.length ? (
        <form className="grant-form" onSubmit={(event) => {
          event.preventDefault();
          const id = String(new FormData(event.currentTarget).get("resource"));
          const resource = grantable.find((entry) => entry.resourceId === id);
          if (resource) start({ kind: "grant", resourceId: id, userId: person.id }, `Conceder acesso manual a ${resource.name} para ${person.name}`);
        }}>
          <label className="field">Recurso
            <select name="resource" required defaultValue="" autoFocus>
              <option value="" disabled>Escolha um recurso</option>
              {grantable.map((entry) => <option key={entry.resourceId} value={entry.resourceId}>{entry.name}</option>)}
            </select>
          </label>
          <p className="hint">A concessão manual vale só para {person.name} e não muda os grupos de membros.</p>
          <div className="actions">
            <button type="button" className="button secondary" onClick={() => { setGranting(false); grantButton.current?.focus(); }}>Cancelar</button>
            <button type="submit" className="button primary">Revisar impacto</button>
          </div>
        </form>
      ) : null}
      {open ? <ChangeReview key={open.key} change={open.change} title={open.title} onClose={(saved) => {
        if (saved && open.change.kind === "grant") setGranting(false);
        close(saved && open.change.kind === "grant" ? grantButton.current ?? heading.current : null);
      }} /> : null}
      {access.length ? (
        <table className="rows access" role="table">
          <caption className="sr-only">Acesso de {person.name} a cada recurso</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Recurso</th>
              <th role="columnheader" scope="col">Situação</th>
              <th role="columnheader" scope="col">Motivo</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {access.map((entry) => (
              <tr role="row" key={entry.resourceId}>
                <th role="rowheader" scope="row">{entry.name}</th>
                <td role="cell" data-label="Situação">
                  <span className={`status ${entry.entitled ? "granted" : "blocked"}`}>
                    {entry.entitled ? <CheckIcon /> : <MinusIcon />} {entry.entitled ? "Liberado" : "Bloqueado"}
                  </span>
                </td>
                <td role="cell" data-label="Motivo">
                  {entry.entitled ? entry.reasons.join(" e ") : entry.unlock}
                  {entry.directGrantId ? (
                    <button type="button" className="button secondary small" aria-label={`Remover concessão manual de ${entry.name}`}
                      onClick={() => start({ kind: "revoke", grantId: entry.directGrantId! }, `Remover a concessão manual de ${entry.name} para ${person.name}`)}>
                      Remover concessão
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">Nenhum recurso foi criado ainda, então não há o que liberar.</p>}
    </section>
  );
}

export function Account({ person, roles, canEdit, canDelete, canReset, notifies }: {
  person: Person; roles: { value: string; label: string }[]; canEdit: boolean; canDelete: boolean; canReset: boolean;
  /** Whether changing the address sends a notice to the current one. */
  notifies: boolean;
}) {
  const reset = useAction(resetSecondFactor);
  const edit = useAction(updatePerson);
  const removal = useAction(removePerson);
  const form = useRef<HTMLFormElement>(null);
  useFocusInvalid(form, edit.result);
  const errors = edit.result?.status === "invalid" ? edit.result.errors : {};
  return (
    <section className="card" aria-labelledby="account-title">
      <h2 id="account-title">Conta</h2>
      {canEdit ? (
        <form ref={form} className="form" onSubmit={(event) => {
          event.preventDefault();
          edit.run({ userId: person.id, ...Object.fromEntries(new FormData(event.currentTarget)) });
        }}>
          <Field name="name" className="field" invalid={errors.name ? true : undefined}>
            <FieldLabel>Nome</FieldLabel>
            <Input defaultValue={person.name} maxLength={100} required />
            <FieldError>{errors.name}</FieldError>
          </Field>
          <Field name="email" className="field" invalid={errors.email ? true : undefined}>
            <FieldLabel>E-mail</FieldLabel>
            <Input type="email" defaultValue={person.email} maxLength={254} required />
            <FieldDescription>
              Se você mudar o e-mail, o novo endereço fica como não confirmado{notifies ? " e o endereço atual recebe um aviso" : ""}.
            </FieldDescription>
            <FieldError>{errors.email}</FieldError>
          </Field>
          <label className="field">Papel administrativo
            <select name="group" defaultValue={person.group} aria-invalid={errors.group ? true : undefined}>
              {roles.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
            </select>
          </label>
          <Outcome result={edit.result} />
          <p className="saved" role="status">{edit.result?.status === "ok" ? "Alterações salvas." : ""}</p>
          <div className="actions">
            <button type="submit" className="button primary" disabled={edit.pending}>{edit.pending ? "Salvando…" : "Salvar alterações"}</button>
          </div>
        </form>
      ) : <p className="muted">Os dados de um proprietário não podem ser alterados por ele mesmo no painel.</p>}
      {canReset && (person.mfaEnabled || reset.result) ? (
        <div className="danger-zone">
          <Outcome result={reset.result} />
          <p className="saved" role="status">{reset.result?.status === "ok" ? "Segundo fator redefinido." : ""}</p>
          {person.mfaEnabled ? (
            <AlertDialog>
              <AlertDialogTrigger className="button danger-outline" disabled={reset.pending}>
                {reset.pending ? "Redefinindo…" : "Redefinir segundo fator"}
              </AlertDialogTrigger>
              <AlertDialogBackdrop className="backdrop" />
              <AlertDialogContent className="dialog">
                <AlertDialogTitle>Redefinir o segundo fator de {person.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Os códigos atuais param de funcionar, as sessões da conta são encerradas e os aplicativos conectados são avisados.
                </AlertDialogDescription>
                <div className="actions">
                  <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
                  <AlertDialogClose className="button danger" onClick={() => reset.run({ userId: person.id })}>
                    Redefinir segundo fator
                  </AlertDialogClose>
                </div>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      ) : null}
      {canDelete ? (
        <div className="danger-zone">
          <Outcome result={removal.result} />
          <AlertDialog>
            <AlertDialogTrigger className="button danger-outline" disabled={removal.pending}>
              {removal.pending ? "Excluindo…" : "Excluir conta"}
            </AlertDialogTrigger>
            <AlertDialogBackdrop className="backdrop" />
            <AlertDialogContent className="dialog">
              <AlertDialogTitle>Excluir a conta de {person.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Os grupos e as concessões manuais desta conta são removidos e não há como desfazer. Sessões abertas em aplicativos podem levar até 60 minutos para terminar.
              </AlertDialogDescription>
              <div className="actions">
                <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
                <AlertDialogClose className="button danger" onClick={() => removal.run({ userId: person.id })}>
                  Excluir conta
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      ) : null}
    </section>
  );
}
