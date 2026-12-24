"use client";

import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { useEffect, useRef, useState } from "react";
import type { InvitationStatus } from "@/src/accounts/status";
import { statusNames } from "@/src/admin/invitations";
import { cancelInvitation, resendInvitation } from "../../actions";
import { CheckIcon, CloseIcon, HistoryIcon, MinusIcon } from "../../_components/icons";
import { LocalTime } from "../../_components/local-time";
import { Outcome, useAction } from "../../_components/outcome";

export type InvitationRow = {
  id: string; email: string; role: string | null; status: InvitationStatus; delivery: "sent" | "failed"; expiresAt: string;
};

const looks = {
  pending: ["blocked", HistoryIcon], accepted: ["granted", CheckIcon],
  expired: ["neutral", MinusIcon], canceled: ["neutral", CloseIcon],
} as const;

/** The result of the last action is above the list: the row it came from may leave the filtered list. */
export function InvitationList({ rows, canSend }: { rows: InvitationRow[]; canSend: boolean }) {
  const resend = useAction(resendInvitation);
  const cancel = useAction(cancelInvitation);
  const [last, setLast] = useState<{ action: "resend" | "cancel"; email: string }>();
  const feedback = useRef<HTMLDivElement>(null);
  const pending = resend.pending || cancel.pending;
  const result = last?.action === "resend" ? resend.result : cancel.result;
  // The button that started it may be gone, so focus moves to what happened.
  useEffect(() => { if (result) feedback.current?.focus(); }, [result]);

  const start = (action: "resend" | "cancel", row: InvitationRow) => {
    resend.reset();
    cancel.reset();
    setLast({ action, email: row.email });
    (action === "resend" ? resend : cancel).run({ invitationId: row.id });
  };

  return (
    <>
      <div ref={feedback} tabIndex={-1} className="feedback">
        {last?.action === "resend" ? <Outcome result={resend.result} /> : <Outcome result={cancel.result} />}
        {last?.action === "resend" && resend.result?.status === "ok" ? (
          resend.result.data.delivery === "sent" ? (
            <p className="notice success" role="status">
              Convite reenviado para {last.email}. O link anterior deixou de valer, e o novo vale por 7 dias.
            </p>
          ) : (
            <p className="notice warning" role="alert">
              O e-mail para {last.email} não saiu. O link anterior deixou de valer: tente reenviar. Se continuar falhando,
              peça ao operador para conferir o envio de e-mail.
            </p>
          )
        ) : null}
        {last?.action === "cancel" && cancel.result?.status === "ok"
          ? <p className="notice success" role="status">Convite de {last.email} cancelado.</p> : null}
      </div>
      {rows.length ? (
        <div className="table-card">
          <table className="rows invitations" role="table">
            <caption className="sr-only">Convites</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">E-mail</th>
                <th role="columnheader" scope="col">Situação</th>
                <th role="columnheader" scope="col">Último envio</th>
                <th role="columnheader" scope="col">Validade</th>
                <th role="columnheader" scope="col"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((row) => {
                const [tone, Icon] = looks[row.status];
                const open = row.status === "pending" || row.status === "expired";
                return (
                  <tr role="row" key={row.id}>
                    <th role="rowheader" scope="row">
                      {row.email}
                      {row.role ? <span className="muted">Papel: {row.role}</span> : null}
                    </th>
                    <td role="cell" data-label="Situação">
                      <span className={`status ${tone}`}><Icon /> {statusNames[row.status]}</span>
                    </td>
                    <td role="cell" data-label="Último envio">
                      {row.delivery === "sent" ? "Enviado" : <strong className="failed">Falhou</strong>}
                    </td>
                    <td role="cell" data-label="Validade" data-empty={!open || undefined}>
                      {open ? <>{row.status === "pending" ? "Expira" : "Expirou"} em <LocalTime value={row.expiresAt} /></> : "Não se aplica"}
                    </td>
                    <td role="cell" className="row-actions" data-empty={!open || undefined}>
                      {open && canSend ? (
                        <button type="button" className="button secondary small" disabled={pending}
                          aria-label={`Reenviar convite para ${row.email}`} onClick={() => start("resend", row)}>
                          Reenviar
                        </button>
                      ) : null}
                      {open ? (
                        <AlertDialog>
                          <AlertDialogTrigger className="button danger-outline small" disabled={pending}
                            aria-label={`Cancelar convite de ${row.email}`}>
                            Cancelar
                          </AlertDialogTrigger>
                          <AlertDialogBackdrop className="backdrop" />
                          <AlertDialogContent className="dialog">
                            <AlertDialogTitle>Cancelar o convite de {row.email}?</AlertDialogTitle>
                            <AlertDialogDescription>O link enviado deixa de funcionar.</AlertDialogDescription>
                            <div className="actions">
                              <AlertDialogClose className="button secondary">Manter convite</AlertDialogClose>
                              <AlertDialogClose className="button danger" onClick={() => start("cancel", row)}>
                                Cancelar convite
                              </AlertDialogClose>
                            </div>
                          </AlertDialogContent>
                        </AlertDialog>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
