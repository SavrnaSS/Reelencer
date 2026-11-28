import { Suspense } from "react";
import BrandStudio, { StudioLoading } from "./BrandStudio";
import styles from "./brandStudio.module.css";

export default function BrandPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.studio}>
          <div aria-hidden className={styles.grid} />
          <main className="mx-auto w-full max-w-[1240px] px-4 py-6 sm:px-6 lg:px-8">
            <StudioLoading />
          </main>
        </div>
      }
    >
      <BrandStudio />
    </Suspense>
  );
}
