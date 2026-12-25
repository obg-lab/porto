// History events in words.
type Named = { name: string | null } | null;
export type DescribedEvent = {
  type: string; outcome: string; account: Named; actor: Named; client: Named; target: Named & { type?: string } | null;
};

export function describeEvent({ type, outcome, account, actor, client, target }: DescribedEvent) {
  const person = account ? account.name ?? "Conta excluída" : "uma conta";
  // A community_admin does not learn which owner acted, so the actor can be absent.
  const by = actor ? actor.name ?? "Conta excluída" : "Um administrador";
  const app = client?.name ?? "um aplicativo excluído";
  const targetName = (fallback: string) => target?.name ?? fallback;
  const failed = outcome === "failure";

  switch (type) {
    case "porto_sign_in":
      return failed ? `Tentativa de entrar como ${person} falhou` : `${person} entrou no Porto`;
    case "admin_sign_in":
      return failed ? `Tentativa de entrar na API de administração como ${person} falhou`
        : `${person} entrou na API de administração`;
    case "federated_sign_in":
      return failed ? `${person} não conseguiu entrar em ${app}` : `${person} entrou em ${app}`;
    case "porto_sign_out":
      return `${person} saiu do Porto`;
    case "client_sign_out":
      if (failed) return `${client?.name ?? "Um aplicativo excluído"} não confirmou o encerramento da sessão de ${person}`;
      return outcome === "pending" ? `O encerramento da sessão de ${person} em ${app} está pendente`
        : `A sessão de ${person} em ${app} foi encerrada`;
    case "access_granted":
      return `${by} deu acesso manual a ${targetName("um recurso excluído")} para ${person}`;
    case "access_revoked":
      return `${by} removeu o acesso manual a ${targetName("um recurso excluído")} de ${person}`;
    case "member_group_joined":
      return `${by} adicionou ${person} ao grupo ${targetName("que foi excluído")}`;
    case "member_group_left":
      return `${by} removeu ${person} do grupo ${targetName("que foi excluído")}`;
    case "client_registered":
      return `${by} registrou o aplicativo ${targetName("excluído")}`;
    case "client_updated":
      return `${by} alterou o aplicativo ${targetName("excluído")}`;
    case "client_disabled":
      return `${by} desativou o aplicativo ${targetName("excluído")}`;
    case "client_enabled":
      return `${by} reativou o aplicativo ${targetName("excluído")}`;
    case "client_secret_replaced":
      return `${by} trocou o segredo do aplicativo ${targetName("excluído")}`;
    case "client_deleted":
      return `${by} excluiu o aplicativo ${targetName("excluído")}`;
    case "mfa_enabled":
      return `${person} ativou o segundo fator`;
    case "mfa_replaced":
      return `${person} trocou o segundo fator`;
    case "mfa_disabled":
      return `${person} removeu o segundo fator`;
    case "mfa_reset":
      return `${actor ? by : "O operador"} redefiniu o segundo fator de ${person}`;
    case "mfa_recovery_code_used":
      return `${person} usou um código de recuperação`;
    case "mfa_recovery_codes_created":
      return `${person} criou novos códigos de recuperação`;
    case "mfa_failed":
      return `Código do segundo fator recusado para ${person}`;
    case "mfa_locked":
      return `O segundo fator de ${person} foi bloqueado por excesso de tentativas`;
    case "invitation_sent":
      if (failed) return `O envio de um convite feito por ${by} falhou`;
      return outcome === "pending" ? `O envio de um convite feito por ${by} está pendente` : `${by} enviou um convite`;
    case "invitation_canceled":
      return `${by} cancelou um convite`;
    case "invitation_accepted":
      return `${person} aceitou o convite`;
    case "email_verified":
      return `${person} confirmou o e-mail`;
    case "email_changed":
      return `${by} alterou o e-mail de ${person}`;
    case "password_reset_requested":
      // Without an account the address was unknown; a failure for one means no link was sent.
      if (!account) return "Recuperação de senha pedida para um e-mail sem conta";
      return failed ? `Recuperação de senha pedida para ${person}, sem envio de link`
        : `Recuperação de senha pedida para ${person}`;
    case "password_reset":
      return `${person} redefiniu a senha`;
    case "password_changed":
      return `${person} alterou a senha`;
    default:
      return `Evento de segurança na conta de ${person}`;
  }
}
