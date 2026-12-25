import Image from "next/image";
import { Manrope } from "next/font/google";
import styles from "./page.module.css";

const heading = Manrope({ variable: "--font-heading", subsets: ["latin"] });

// Only says whose address this is. Members arrive from an application, administrators at /admin.
export default function Home() {
  return (
    <main className={`${styles.page} ${heading.variable}`}>
      <div className={styles.doorway}>
        <Image unoptimized priority alt="" src="/porto-mark.svg" width={88} height={88} />
        <h1>Porto</h1>
        <p lang="en">next gen community manager</p>
      </div>
    </main>
  );
}
