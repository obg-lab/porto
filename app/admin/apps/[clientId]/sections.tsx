"use client";

import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useState } from "react";
import { Outcome, useAction } from "../../_components/outcome";
import { removeApp, replaceAppSecret, setAppEnabled } from "../actions";
import { ClientId, SecretPanel } from "../secret";

export function Credentials({ clientId, name }: { clientId: string; name: string }) {
  const replace = useAction(replaceAppSecret);
  const secret = replace.result?.status === "ok" ? replace.result.data.secret : undefined;
  return (
    <section className="card" aria-labelledby="credentials-title">
      <h2 id="credentials-title">ID e segredo</h2>
      {secret ? <SecretPanel clientId={clientId} secret={secret} onDone={replace.reset} /> : (
        <>
          <ClientId value={clientId} />
          <p className="muted">O segredo foi mostrado uma única vez, quando foi criado. Se ele se perdeu ou vazou, troque por outro.</p>
        </>
      )}
      <Outcome result={replace.result} />
      <AlertDialog>
        <AlertDialogTrigger className="button secondary" disabled={replace.pending}>
          {replace.pending ? "Trocando…" : "Trocar segredo"}
        </AlertDialogTrigger>
        <AlertDialogBackdrop className="backdrop" />
        <AlertDialogContent className="dialog">
          <AlertDialogTitle>Trocar o segredo de {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            O segredo atual para de funcionar na hora. O aplicativo deixa de conseguir entrar pessoas até você colocar o novo segredo nele. Quem já está com a sessão aberta continua.
          </AlertDialogDescription>
          <div className="actions">
            <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
            <AlertDialogClose className="button danger" onClick={() => replace.run({ clientId })}>Trocar segredo</AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function Lifecycle({ clientId, name, enabled }: { clientId: string; name: string; enabled: boolean }) {
  const toggle = useAction(setAppEnabled);
  const removal = useAction(removeApp);
  const [confirmation, setConfirmation] = useState("");
  const invalid = removal.result?.status === "invalid" ? removal.result.errors.confirmation : undefined;
  return (
    <section className="card" aria-labelledby="lifecycle-title">
      <h2 id="lifecycle-title">Desativar ou excluir</h2>
      <p className="muted">
        {enabled ? "Desativar interrompe o aplicativo sem perder a configuração. É possível reativar depois." : "O aplicativo está desativado. Reativar volta a permitir entradas com o mesmo segredo."}
      </p>
      <Outcome result={toggle.result} />
      <p className="saved" role="status">
        {toggle.result?.status === "ok" ? (enabled ? "Aplicativo reativado." : "Aplicativo desativado.") : ""}
      </p>
      {enabled ? (
        <AlertDialog>
          <AlertDialogTrigger className="button danger" disabled={toggle.pending}>
            {toggle.pending ? "Desativando…" : "Desativar aplicativo"}
          </AlertDialogTrigger>
          <AlertDialogBackdrop className="backdrop" />
          <AlertDialogContent className="dialog">
            <AlertDialogTitle>Desativar {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Ninguém consegue mais entrar por ele, e o Porto avisa o aplicativo para encerrar as sessões abertas. Se o aviso falhar, elas podem levar até 60 minutos para terminar.
            </AlertDialogDescription>
            <div className="actions">
              <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
              <AlertDialogClose className="button danger" onClick={() => toggle.run({ clientId, enabled: false })}>Desativar</AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      ) : (
        <button type="button" className="button primary" disabled={toggle.pending} onClick={() => toggle.run({ clientId, enabled: true })}>
          {toggle.pending ? "Reativando…" : "Reativar aplicativo"}
        </button>
      )}
      <div className="danger-zone">
        <Outcome result={removal.result} />
        {invalid ? <p className="notice error" role="alert">{invalid}</p> : null}
        <AlertDialog onOpenChange={(open) => { if (open) setConfirmation(""); }}>
          <AlertDialogTrigger className="button danger-outline" disabled={removal.pending}>
            {removal.pending ? "Excluindo…" : "Excluir aplicativo"}
          </AlertDialogTrigger>
          <AlertDialogBackdrop className="backdrop" />
          <AlertDialogContent className="dialog">
            <AlertDialogTitle>Excluir {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              O ID, o segredo e os vínculos são apagados e não há como desfazer. O histórico continua. Para registrar de novo, será preciso reconfigurar o aplicativo.
            </AlertDialogDescription>
            <Field name="confirmation" className="field">
              <FieldLabel>Digite “{name}” para confirmar</FieldLabel>
              <Input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" />
              <FieldError />
            </Field>
            <div className="actions">
              <AlertDialogClose className="button secondary">Cancelar</AlertDialogClose>
              <AlertDialogClose className="button danger" disabled={confirmation.trim() !== name}
                onClick={() => removal.run({ clientId, confirmation })}>
                Excluir aplicativo
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </section>
  );
}
