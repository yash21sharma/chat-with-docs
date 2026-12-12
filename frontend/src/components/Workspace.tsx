"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, ask, type Conversation, type DocumentItem, type Message, type User } from "@/lib/api";
import { Answer } from "./Answer";
import { Documents } from "./Documents";

type Pending = { question: string; text: string; stage: string } | null;

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDocs, setShowDocs] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else setError(err instanceof Error ? err.message : "Something went wrong");
    },
    [router],
  );

  const loadDocuments = useCallback(async () => {
    try {
      const r = await api<{ documents: DocumentItem[] }>("/documents");
      setDocuments(r.documents);
      setSelected((s) => new Set([...s].filter((id) => r.documents.some((d) => d.id === id))));
    } catch (err) {
      handleAuthError(err);
    }
  }, [handleAuthError]);

  const loadConversations = useCallback(async () => {
    const r = await api<{ conversations: Conversation[] }>("/conversations");
    setConversations(r.conversations);
    return r.conversations;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ user: User }>("/auth/me");
        setUser(me.user);
        await Promise.all([loadDocuments(), loadConversations()]);
      } catch (err) {
        handleAuthError(err);
      }
    })();
  }, [handleAuthError, loadConversations, loadDocuments]);

  // Poll while anything is still being processed.
  const processing = documents.some((d) => d.versions.some((v) => v.status === "queued" || v.status === "processing"));
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return;
    }
    api<{ messages: Message[] }>(`/conversations/${activeId}/messages`).then((r) => setMessages(r.messages), handleAuthError);
  }, [activeId, handleAuthError]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pending?.text]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const question = input.trim();
    if (!question || pending) return;
    setError(null);
    let convId = activeId;
    try {
      if (!convId) {
        const r = await api<{ conversation: Conversation }>("/conversations", { method: "POST" });
        convId = r.conversation.id;
        setActiveId(convId);
      }
    } catch (err) {
      return handleAuthError(err);
    }
    setInput("");
    const optimistic: Message = { id: `tmp-${Date.now()}`, role: "user", content: question, citations: [], grounding: null, createdAt: new Date().toISOString() };
    setMessages((m) => [...m, optimistic]);
    setPending({ question, text: "", stage: "searching" });
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await ask(
        convId,
        question,
        selected.size ? [...selected] : undefined,
        {
          onStatus: (s) => setPending((p) => (p ? { ...p, stage: s.stage } : p)),
          onDelta: (t) => setPending((p) => (p ? { ...p, text: p.text + t } : p)),
          onFinal: (m) => setMessages((ms) => [...ms, m]),
          onError: (err, m) => {
            if (m) setMessages((ms) => [...ms, m]);
            else setError(err);
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Connection lost");
    } finally {
      setPending(null);
      abortRef.current = null;
      void loadConversations();
    }
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  async function deleteAccount() {
    if (!window.confirm("Delete your account, all your documents and all your chats? This can't be undone.")) return;
    await api("/auth/me", { method: "DELETE" });
    router.replace("/signup");
  }

  async function deleteConversation(id: string) {
    await api(`/conversations/${id}`, { method: "DELETE" });
    if (id === activeId) setActiveId(null);
    void loadConversations();
  }

  const readyCount = documents.filter((d) => d.currentVersionId).length;

  if (!user) return <div className="flex h-full items-center justify-center text-sm text-stone-500">Loading…</div>;

  return (
    <div className="flex h-full">
      {/* Conversations */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-stone-200 bg-white md:flex">
        <div className="p-3">
          <button onClick={() => setActiveId(null)} className="w-full rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-700">
            New chat
          </button>
        </div>
        <ul className="flex-1 overflow-y-auto px-2">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button
                onClick={() => setActiveId(c.id)}
                className={`flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm ${c.id === activeId ? "bg-stone-100 font-medium" : "hover:bg-stone-50"}`}
                title={c.title}
              >
                {c.title}
              </button>
              <button onClick={() => deleteConversation(c.id)} className="hidden px-1 text-xs text-stone-400 hover:text-red-700 group-hover:block" title="Delete chat">
                ✕
              </button>
            </li>
          ))}
        </ul>
        <div className="border-t border-stone-200 p-3 text-xs text-stone-500">
          <div className="truncate" title={user.email}>{user.email}</div>
          <div className="mt-1 flex gap-3">
            <button onClick={logout} className="underline hover:text-stone-900">Sign out</button>
            <button onClick={deleteAccount} className="underline hover:text-red-700">Delete account</button>
          </div>
        </div>
      </aside>

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-2 md:hidden">
          <span className="font-semibold">DocChat</span>
          <button onClick={() => setShowDocs((s) => !s)} className="text-sm underline">{showDocs ? "Chat" : `Documents (${documents.length})`}</button>
        </header>
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-6">
            {messages.length === 0 && !pending && (
              <div className="mt-16 text-center">
                <h1 className="text-2xl font-semibold">Ask your documents</h1>
                <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
                  {readyCount === 0
                    ? "Upload a PDF, Word document or text file on the right. Once it shows Ready, ask anything about it."
                    : "Answers come only from your documents, with numbered sources you can open. If the answer isn't there, you'll be told so."}
                </p>
              </div>
            )}
            <div className="space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-stone-900 px-4 py-2 text-sm text-white">{m.content}</div>
                  </div>
                ) : (
                  <div key={m.id} className="text-[15px]">
                    <Answer content={m.content} citations={m.citations} grounding={m.grounding} documents={documents} />
                  </div>
                ),
              )}
              {pending && (
                <div className="text-[15px]">
                  {pending.text ? (
                    <Answer content={pending.text} citations={[]} grounding={null} documents={documents} streaming />
                  ) : (
                    <div className="flex items-center gap-2 text-sm text-stone-500">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-stone-400" />
                      {pending.stage === "searching" ? "Searching your documents…" : "Writing the answer…"}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div ref={bottom} />
          </div>
        </div>
        <div className="border-t border-stone-200 bg-white">
          <form onSubmit={send} className="mx-auto max-w-3xl px-4 py-3">
            {error && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <div className="flex gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={1}
                maxLength={4000}
                placeholder={selected.size ? `Ask about the ${selected.size} selected document${selected.size > 1 ? "s" : ""}…` : "Ask a question about your documents…"}
                className="max-h-40 min-h-[42px] flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500"
              />
              {pending ? (
                <button type="button" onClick={() => abortRef.current?.abort()} className="rounded-lg border border-stone-300 px-4 text-sm">
                  Stop
                </button>
              ) : (
                <button disabled={!input.trim()} className="rounded-lg bg-stone-900 px-4 text-sm font-medium text-white disabled:opacity-40">
                  Ask
                </button>
              )}
            </div>
          </form>
        </div>
      </main>

      {/* Documents */}
      <aside className={`${showDocs ? "fixed inset-0 top-10 z-10 flex" : "hidden"} w-full flex-col border-l border-stone-200 bg-stone-50 md:static md:flex md:w-80 md:shrink-0`}>
        <Documents
          documents={documents}
          selected={selected}
          onToggle={(id) =>
            setSelected((s) => {
              const n = new Set(s);
              if (n.has(id)) n.delete(id);
              else n.add(id);
              return n;
            })
          }
          onChanged={loadDocuments}
          onDelete={async (id) => {
            await api(`/documents/${id}`, { method: "DELETE" });
            await loadDocuments();
            if (activeId) {
              const r = await api<{ messages: Message[] }>(`/conversations/${activeId}/messages`);
              setMessages(r.messages);
            }
          }}
        />
      </aside>
    </div>
  );
}
