"use client";

import { useRef, useState } from "react";
import { ApiError, type DocumentItem, type Version } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md";

function statusBadge(v: Version | undefined) {
  if (!v) return null;
  const map: Record<Version["status"], [string, string]> = {
    queued: ["Queued", "bg-stone-100 text-stone-700"],
    processing: ["Processing…", "bg-sky-100 text-sky-800"],
    ready: ["Ready", "bg-emerald-100 text-emerald-800"],
    failed: ["Failed", "bg-red-100 text-red-800"],
    superseded: ["Replaced", "bg-stone-100 text-stone-500"],
  };
  const [label, cls] = map[v.status];
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>{label}</span>;
}

async function uploadFile(file: File, documentId?: string) {
  const form = new FormData();
  form.append("file", file);
  if (documentId) form.append("documentId", documentId);
  const res = await fetch("/api/documents", { method: "POST", body: form, headers: { "X-Requested-With": "chatdocs" } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Upload failed");
  return data as { documentId: string; versionNo: number; isNewVersion: boolean; title: string };
}

export function Documents({
  documents,
  selected,
  onToggle,
  onChanged,
  onDelete,
}: {
  documents: DocumentItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onChanged: () => void;
  onDelete: (id: string) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionTarget, setVersionTarget] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ id: number; text: string; tone: "info" | "error" }[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const notify = (text: string, tone: "info" | "error" = "info") => {
    const id = Date.now() + Math.random();
    setNotices((n) => [...n, { id, text, tone }]);
    setTimeout(() => setNotices((n) => n.filter((x) => x.id !== id)), 8000);
  };

  async function handleFiles(files: FileList | File[], documentId?: string) {
    setBusy(true);
    for (const file of Array.from(files)) {
      try {
        const r = await uploadFile(file, documentId);
        if (r.versionNo > 1) notify(`"${r.title}" uploaded as version ${r.versionNo}. Answers switch to it as soon as it finishes processing; the old version is then removed.`);
      } catch (err) {
        notify(`${file.name}: ${err instanceof Error ? err.message : "Upload failed"}`, "error");
      }
    }
    setBusy(false);
    onChanged();
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <h2 className="font-semibold">Your documents</h2>
        <span className="text-xs text-stone-500">{documents.length}</span>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) void handleFiles(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        className={`mx-4 cursor-pointer rounded-lg border-2 border-dashed px-3 py-4 text-center text-sm transition ${
          dragging ? "border-sky-400 bg-sky-50" : "border-stone-300 hover:border-stone-400"
        }`}
      >
        {busy ? "Uploading…" : <>Drop files or <span className="underline">browse</span></>}
        <div className="mt-1 text-xs text-stone-500">PDF, DOCX, TXT, MD · up to 25 MB</div>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => e.target.files && handleFiles(e.target.files).then(() => (e.target.value = ""))} />
      </div>
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          if (e.target.files?.[0] && versionTarget) void handleFiles([e.target.files[0]], versionTarget);
          e.target.value = "";
        }}
      />

      <div className="space-y-1 px-4 pt-2">
        {notices.map((n) => (
          <div key={n.id} className={`rounded-md px-3 py-2 text-xs ${n.tone === "error" ? "bg-red-50 text-red-800" : "bg-sky-50 text-sky-900"}`}>
            {n.text}
          </div>
        ))}
      </div>

      {documents.length > 0 && (
        <p className="px-4 pt-3 text-xs text-stone-500">
          {selected.size === 0 ? "Questions search all ready documents. Tick documents to search only those." : `Searching ${selected.size} selected document${selected.size > 1 ? "s" : ""}.`}
        </p>
      )}

      <ul className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {documents.map((d) => {
          const latest = d.versions[0];
          const current = d.versions.find((v) => v.id === d.currentVersionId);
          const pendingNewer = latest && current && latest.id !== current.id && latest.status !== "failed";
          return (
            <li key={d.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={!current}
                  checked={selected.has(d.id)}
                  onChange={() => onToggle(d.id)}
                  aria-label={`Search only ${d.title}`}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium" title={d.title}>
                    {d.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
                    {statusBadge(current ?? latest)}
                    {current && <span>v{current.versionNo}</span>}
                    {current?.pageCount && <span>· {current.pageCount} pages</span>}
                  </div>
                  {pendingNewer && (
                    <div className="mt-1 text-xs text-sky-800">
                      Version {latest.versionNo} is {latest.status === "queued" ? "queued" : "processing"}. Answers still use v{current!.versionNo} until it&apos;s ready.
                    </div>
                  )}
                  {latest?.status === "failed" && <div className="mt-1 text-xs text-red-700">v{latest.versionNo}: {latest.error}</div>}
                  {(current ?? latest)?.warnings?.map((w) => (
                    <div key={w} className="mt-1 text-xs text-amber-800">
                      {w}
                    </div>
                  ))}
                  <div className="mt-2 flex gap-3 text-xs">
                    <button
                      className="text-stone-600 underline hover:text-stone-900"
                      onClick={() => {
                        setVersionTarget(d.id);
                        versionInput.current?.click();
                      }}
                    >
                      Upload new version
                    </button>
                    {confirmDelete === d.id ? (
                      <span className="flex gap-2">
                        <span className="text-red-700">Delete permanently?</span>
                        <button
                          className="font-medium text-red-700 underline"
                          onClick={async () => {
                            setConfirmDelete(null);
                            try {
                              await onDelete(d.id);
                              notify(`Deleted "${d.title}", its search index, and any answers that quoted it.`);
                            } catch (err) {
                              notify(err instanceof Error ? err.message : "Delete failed", "error");
                            }
                          }}
                        >
                          Yes
                        </button>
                        <button className="underline" onClick={() => setConfirmDelete(null)}>
                          No
                        </button>
                      </span>
                    ) : (
                      <button className="text-stone-600 underline hover:text-red-700" onClick={() => setConfirmDelete(d.id)}>
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
        {documents.length === 0 && <li className="py-6 text-center text-sm text-stone-500">No documents yet. Upload one to start asking questions.</li>}
      </ul>
    </div>
  );
}
