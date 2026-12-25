import Link from "next/link";
import { BackIcon } from "../_components/icons";

export const BackToAccess = () => (
  <p><Link className="text-link" href="/admin/access"><BackIcon /> Voltar para grupos e recursos</Link></p>
);
