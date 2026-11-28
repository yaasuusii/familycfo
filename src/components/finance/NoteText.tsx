import { splitNote } from "@/lib/sms-import";
import { cn } from "@/lib/utils";

/**
 * A transaction note: the written part as text, any receipt link as a short
 * "View Receipt" link instead of a raw URL. Renders nothing for an empty note.
 */
export function NoteText({ notes, clamp, className }: { notes: string | null; clamp?: boolean; className?: string }) {
  const { text, url } = splitNote(notes);
  if (!text && !url) return null;
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-2", className)}>
      {text && <span className={clamp ? "line-clamp-2" : undefined}>{text}</span>}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-blue-500 hover:underline">
          View Receipt
        </a>
      )}
    </span>
  );
}
