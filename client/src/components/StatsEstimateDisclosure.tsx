import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export function StatsEstimateDisclosure({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-3 shrink-0">
      <button
        type="button"
        className="mp-btn mp-btn-sm self-start"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? t('stats.page.estimates.hide') : t('stats.page.estimates.show')}
      </button>
      {open ? children : null}
    </div>
  );
}
