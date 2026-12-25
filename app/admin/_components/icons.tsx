// One stroke weight, drawn on a 20px grid. Decorative: the label next to each carries the meaning.
const icon = (path: string) => function Icon() {
  return (
    <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 20 20" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
};

export const OverviewIcon = icon("M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z");
export const MembersIcon = icon("M10 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3.5 17c.6-3 3.2-4.5 6.5-4.5s5.9 1.5 6.5 4.5");
export const AppsIcon = icon("M3 4h14v12H3zM3 8h14M6 6h.01");
export const HistoryIcon = icon("M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM10 6.5V10l2.5 1.5");
export const AccessIcon = icon("M3 4h14v12H3zM3 8.5h14M8.5 8.5V16");
export const CheckIcon = icon("M4 10.5 8 14.5 16 5.5");
export const MinusIcon = icon("M5 10h10");
export const PlusIcon = icon("M10 4v12M4 10h12");
export const CloseIcon = icon("M5 5l10 10M15 5 5 15");
export const BackIcon = icon("M16 10H4M9 5l-5 5 5 5");
export const MenuIcon = icon("M3 5h14M3 10h14M3 15h14");
export const ChevronIcon = icon("M5 7.5l5 5 5-5");
