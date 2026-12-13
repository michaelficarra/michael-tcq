/** The grab handle at the top of a phone's sheets, and of the bar that a hidden poll leaves, which can be swiped (see `useSheetSwipe`). */
export function SheetHandle({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`mx-auto h-1 w-9 rounded-full bg-stone-300 dark:bg-stone-600 ${className}`} />
  );
}
