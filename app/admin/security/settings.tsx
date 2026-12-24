"use client";

import { SecondFactorSettings } from "../../sso/mfa/_components/settings";
import { confirmReplacement, createRecoveryCodes, replaceFactor } from "./actions";

const actions = { replace: replaceFactor, createCodes: createRecoveryCodes, confirm: confirmReplacement };

export function Settings({ recoveryCodesLeft }: { recoveryCodesLeft: number }) {
  return <SecondFactorSettings actions={actions} recoveryCodesLeft={recoveryCodesLeft}
    signInHref="/sso/sign-in?return_to=%2Fadmin%2Fsecurity" />;
}
