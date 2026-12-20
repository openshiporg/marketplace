"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  ChatContainerRoot,
  ChatContainerContent,
  ChatContainerScrollAnchor,
} from "@/features/marketplace/components/dual-sidebar/chat-container";
import { ScrollButton } from "@/features/marketplace/components/dual-sidebar/scroll-button";
import { ArrowRight, ArrowUp, Menu, PanelLeftClose, PanelLeftOpen, SquarePen } from "lucide-react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { LoadingState } from "@/components/beautiful-ui/loading-state";
import { cn } from "@/lib/utils";

// UI Components
import { Button } from "@/components/ui/button";
import { checkSharedKeysAvailable } from "@/features/marketplace/actions/ai-chat";
import { ModeSplitButton } from "@/features/marketplace/components/dual-sidebar/mode-split-button";
import { useAiConfig } from "@/features/marketplace/hooks/use-ai-config";
import {
  applyCartLifecycleFromToolResult,
  getMcpToolResultData,
  serializeCartMutation,
} from "@/lib/cart-client-actions";
import { getAllCartIds, getAllCartProofs } from "@/lib/cart-storage";
import { getAllSessions } from "@/lib/session-storage";
import { buildMarketplaceMcpHeaders } from "@/lib/mcp-client-headers";
import {
  getDefaultMarketplaceConfig,
  getMarketplaceConfig,
  MARKETPLACE_CONFIG_UPDATED_EVENT,
  MARKETPLACE_STORAGE_KEY,
  type MarketplaceStore,
} from "@/lib/marketplace-storage";
import { ChatUnactivatedState } from "@/features/marketplace/components/dual-sidebar/chat-unactivated-state";

// The welcome screen needs none of these, so they load after it is on screen: the message
// renderer (markdown, store cards, card payment) and the two AI settings dialogs.
const loadAIMessage = () => import("@/features/marketplace/components/ai-message").then((m) => m.AIMessage);
const AIMessage = dynamic(loadAIMessage, { ssr: false });
const AIActivationDialog = dynamic(() => import("@/features/marketplace/components/dual-sidebar/ai-activation-dialog").then((m) => m.AIActivationDialog), { ssr: false });
const AISettingsDialog = dynamic(() => import("@/features/marketplace/components/dual-sidebar/ai-settings-dialog").then((m) => m.AISettingsDialog), { ssr: false });
import { CartsDropdown } from "@/features/marketplace/components/dual-sidebar/carts-dropdown";
import { ChatThreadTabs } from "@/features/marketplace/components/dual-sidebar/chat-thread-tabs";
import { PromptSuggestions } from "@/features/marketplace/components/dual-sidebar/prompt-suggestions";
import { useChatThreads } from "@/features/marketplace/hooks/use-chat-threads";
import { MarketplaceSidebar } from "./_components/marketplace-sidebar";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { directDiscoveryRequestForUserText, type MarketplaceDiscoveryRequest } from "@/lib/marketplace-discovery";
// Main AI Chat Page Component
export default function HomePage() {
  const [user] = useState<{ name?: string } | null>(null);
  const { config: aiConfig, sharedKeys } = useAiConfig();
  const {
    threads,
    activeThread,
    activeThreadId,
    isHydrated: areThreadsHydrated,
    createThread,
    selectThread,
    saveThread,
    closeThread,
  } = useChatThreads();
  const chatScrollContextRef = useRef<StickToBottomContext | null>(null);
  const restoredThreadIdRef = useRef<string | null>(null);
  const restoringMessagesSignatureRef = useRef<string | null>(null);
  const latestMessagesRef = useRef<UIMessage[]>([]);
  const activeThreadIdRef = useRef(activeThreadId);
  const inputRef = useRef("");
  // Text typed into the prompt before the page became interactive.
  const [typedEarly] = useState(() =>
    typeof document === "undefined" ? "" : document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Prompt"]')?.value || "",
  );
  const [cartIdsState, setCartIdsState] = useState<Record<string, string>>({});
  const [cartProofsState, setCartProofsState] = useState<Record<string, string>>({});
  const [sessionTokensState, setSessionTokensState] = useState<Record<string, string>>({});
  const [directCartMessage, setDirectCartMessage] = useState<UIMessage | null>(null);
  const [input, setInput] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [selectedMode, setSelectedMode] = useState<
    "env" | "local" | "disabled"
  >("env");
  const [showActivationDialog, setShowActivationDialog] = useState(false);
  const [showSettingsDialog, setShowSettingsDialog] = useState(false);
  // The dialogs are fetched the first time one is opened and then stay mounted, so closing still animates.
  const [dialogsUsed, setDialogsUsed] = useState(false);
  if (!dialogsUsed && (showActivationDialog || showSettingsDialog)) setDialogsUsed(true);

  // Fetch the message renderer once the welcome screen is idle, so the first answer is not kept waiting for it.
  useEffect(() => {
    const warm = () => { void loadAIMessage(); };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, []);
  const [sharedKeysStatus, setSharedKeysStatus] = useState<{
    available: boolean;
    missing: { apiKey: boolean; model: boolean; maxTokens: boolean };
  } | null>(null);
  const [marketplaceConfig, setMarketplaceConfigState] = useState<MarketplaceStore[]>(
    getDefaultMarketplaceConfig
  );

  // The bundled JSON is the initial fallback. Once the user manages stores,
  // keep every chat request synchronized with their localStorage override.
  useEffect(() => {
    const syncMarketplaceConfig = () => {
      setMarketplaceConfigState(getMarketplaceConfig());
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === MARKETPLACE_STORAGE_KEY) syncMarketplaceConfig();
    };

    syncMarketplaceConfig();
    window.addEventListener(MARKETPLACE_CONFIG_UPDATED_EVENT, syncMarketplaceConfig);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(MARKETPLACE_CONFIG_UPDATED_EVENT, syncMarketplaceConfig);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  useEffect(() => {
    if (aiConfig.enabled) {
      setSelectedMode(aiConfig.keyMode);
    } else {
      setSelectedMode("disabled");
    }
  }, [aiConfig.enabled, aiConfig.keyMode]);

  useEffect(() => {
    const loadCartIds = () => {
      try {
        setCartIdsState(getAllCartIds());
        setCartProofsState(getAllCartProofs());
      } catch (error) {
        console.error('[AI Chat] Error loading cart identity:', error);
      }
    };
    loadCartIds();
    window.addEventListener('storage', loadCartIds);
    const handleCartUpdate = () => loadCartIds();
    window.addEventListener('cartUpdated', handleCartUpdate);
    return () => {
      window.removeEventListener('storage', loadCartIds);
      window.removeEventListener('cartUpdated', handleCartUpdate);
    };
  }, []);

  useEffect(() => {
    const loadSessionTokens = () => {
      try {
        const sessions = getAllSessions();
        const tokens: Record<string, string> = {};
        Object.entries(sessions).forEach(([storeId, sessionInfo]) => {
          if (sessionInfo?.token) {
            tokens[storeId] = sessionInfo.token;
          }
        });
        setSessionTokensState(tokens);
      } catch (error) {
        console.error('[AI Chat] Error loading session tokens:', error);
      }
    };
    loadSessionTokens();
    window.addEventListener('storage', loadSessionTokens);
    const handleSessionUpdate = () => loadSessionTokens();
    window.addEventListener('sessionUpdated', handleSessionUpdate);
    return () => {
      window.removeEventListener('storage', loadSessionTokens);
      window.removeEventListener('sessionUpdated', handleSessionUpdate);
    };
  }, []);

  useEffect(() => {
    const checkStatus = async () => {
      try {
        const status = await checkSharedKeysAvailable();
        setSharedKeysStatus(status);
      } catch (error) {
        console.error("Failed to check shared keys status:", error);
      }
    };
    checkStatus();
  }, []);

  const chatBody = useMemo(() => {
    if (aiConfig.keyMode === "local") {
      return {
        useLocalKeys: true,
        provider: aiConfig.localKeys?.provider,
        customEndpoint: aiConfig.localKeys?.customEndpoint,
        apiKey: aiConfig.localKeys?.apiKey,
        model: aiConfig.localKeys?.model,
        maxTokens: aiConfig.localKeys?.maxTokens,
        cartIds: cartIdsState,
        cartProofs: cartProofsState,
        sessionTokens: sessionTokensState,
        marketplaceConfig,
      };
    } else if (aiConfig.keyMode === "env") {
      return {
        useGlobalKeys: true,
        cartIds: cartIdsState,
        cartProofs: cartProofsState,
        sessionTokens: sessionTokensState,
        marketplaceConfig,
      };
    }
    return {
      cartIds: cartIdsState,
      cartProofs: cartProofsState,
      sessionTokens: sessionTokensState,
      marketplaceConfig,
    };
  }, [aiConfig.keyMode, aiConfig.localKeys, cartIdsState, cartProofsState, sessionTokensState, marketplaceConfig]);

  // useChat creates its Chat instance once. Keep one transport and resolve the
  // request body at send time so switching Global/Local never uses stale keys.
  const chatBodyRef = useRef(chatBody);
  chatBodyRef.current = chatBody;
  const chatTransport = useMemo(() => new DefaultChatTransport({
    api: "/api/completion",
    prepareSendMessagesRequest: ({ id, messages, trigger, messageId, body }) => ({
      body: {
        ...body,
        ...chatBodyRef.current,
        // Read cart credentials synchronously at submission time so a request
        // immediately after refresh cannot race the localStorage effects.
        cartIds: getAllCartIds(),
        cartProofs: getAllCartProofs(),
        id,
        messages,
        trigger,
        messageId,
      },
    }),
  }), []);

  const { messages, status, error: chatError, regenerate, sendMessage, stop, setMessages, clearError } =
    useChat({
      transport: chatTransport,
      onError: (error) => {
        console.error("Chat error:", error);
      },
    });

  const [isSearchingStores, setIsSearchingStores] = useState(false);
  const directSearchedMessageIdRef = useRef<string | null>(null);
  const isLoading = status === 'streaming' || status === 'submitted' || isSearchingStores;
  latestMessagesRef.current = messages;
  activeThreadIdRef.current = activeThreadId;
  inputRef.current = input;

  // The set itself is the visit token. Old finally blocks only touch their own set.
  const pendingSuggestions = useRef(new Set<string>());
  const endDiscoveryVisit = useCallback(() => {
    pendingSuggestions.current = new Set<string>();
  }, []);
  useEffect(() => {
    window.addEventListener('pagehide', endDiscoveryVisit);
    return () => { window.removeEventListener('pagehide', endDiscoveryVisit); endDiscoveryVisit(); };
  }, [endDiscoveryVisit]);

  const restoreThread = useCallback((thread: NonNullable<typeof activeThread>) => {
    endDiscoveryVisit();
    const firstRestore = restoredThreadIdRef.current === null;
    restoredThreadIdRef.current = thread.id;
    restoringMessagesSignatureRef.current = JSON.stringify(thread.messages);
    setMessages(thread.messages);
    // Text entered before hydration belongs only to the first restored prompt.
    setInput(thread.draft || (firstRestore ? typedEarly : ""));
    setDirectCartMessage(null);
  }, [endDiscoveryVisit, setMessages, typedEarly]);

  // A returning shopper's open chat is hidden behind the welcome for one frame at most (see layout.tsx).
  useEffect(() => {
    if (!areThreadsHydrated) return;
    const frame = requestAnimationFrame(() => {
      delete document.documentElement.dataset.chatRestoring;
    });
    return () => cancelAnimationFrame(frame);
  }, [areThreadsHydrated]);

  useEffect(() => {
    if (!areThreadsHydrated || !activeThread) return;
    if (restoredThreadIdRef.current === activeThread.id) return;
    restoreThread(activeThread);
  }, [activeThread, areThreadsHydrated, restoreThread]);

  useEffect(() => {
    if (!areThreadsHydrated || !activeThreadId || restoredThreadIdRef.current !== activeThreadId) return;
    if (status === 'streaming' || status === 'submitted') return;

    const messageSignature = JSON.stringify(messages);
    if (restoringMessagesSignatureRef.current !== null) {
      if (messageSignature === restoringMessagesSignatureRef.current) {
        restoringMessagesSignatureRef.current = null;
      }
      return;
    }
    saveThread(activeThreadId, messages, inputRef.current);
  }, [activeThreadId, areThreadsHydrated, messages, saveThread, status]);

  useEffect(() => {
    const persistCurrentThread = () => {
      const threadId = activeThreadIdRef.current;
      if (threadId && restoredThreadIdRef.current === threadId) {
        saveThread(threadId, latestMessagesRef.current, inputRef.current);
      }
    };
    window.addEventListener('pagehide', persistCurrentThread);
    return () => window.removeEventListener('pagehide', persistCurrentThread);
  }, [saveThread]);

  const saveCurrentThread = useCallback(() => {
    if (activeThreadId && restoredThreadIdRef.current === activeThreadId) {
      saveThread(activeThreadId, messages, input);
    }
  }, [activeThreadId, input, messages, saveThread]);

  const handleNewThread = useCallback(() => {
    if (isLoading) return;
    if (messages.length === 0 && !input.trim()) {
      endDiscoveryVisit();
      setDirectCartMessage(null);
      return;
    }
    saveCurrentThread();
    const next = createThread();
    const thread = next.threads.find((candidate) => candidate.id === next.activeThreadId);
    if (thread) restoreThread(thread);
  }, [createThread, endDiscoveryVisit, input, isLoading, messages.length, restoreThread, saveCurrentThread]);

  const handleThreadSelect = useCallback((threadId: string) => {
    if (isLoading || threadId === activeThreadId) return;
    saveCurrentThread();
    const next = selectThread(threadId);
    const thread = next.threads.find((candidate) => candidate.id === threadId);
    if (thread) restoreThread(thread);
  }, [activeThreadId, isLoading, restoreThread, saveCurrentThread, selectThread]);

  const handleThreadClose = useCallback((threadId: string) => {
    if (isLoading) return;
    const closingActiveThread = threadId === activeThreadId;
    const next = closeThread(threadId);
    if (!closingActiveThread) return;
    const thread = next.threads.find((candidate) => candidate.id === next.activeThreadId);
    if (thread) restoreThread(thread);
    else endDiscoveryVisit();
  }, [activeThreadId, closeThread, endDiscoveryVisit, isLoading, restoreThread]);

  const beginFollowingLatest = useCallback(() => {
    const context = chatScrollContextRef.current;
    if (!context) return () => undefined;

    let finishDuration!: () => void;
    let finished = false;
    const duration = new Promise<void>((resolve) => {
      finishDuration = resolve;
    });

    void context.scrollToBottom({
      animation: "smooth",
      duration,
    });

    return () => {
      if (finished) return;
      finished = true;
      requestAnimationFrame(finishDuration);
    };
  }, []);

  const handleActivationComplete = () => {
    setSelectedMode(aiConfig.keyMode);
  };

  const handleSettingsSave = () => {
    setSelectedMode(aiConfig.keyMode);
  };

  const handleActivationOpen = () => {
    setShowActivationDialog(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (input.trim()) {
        sendMessage({ text: input });
        setInput("");
      }
    }
  };

  /** Ask the stores directly, with no model in between. Returns the tool result, or null when it fails. */
  const callDiscoveryTool = async ({ toolName, input }: MarketplaceDiscoveryRequest) => {
    const discoverResponse = await fetch('/api/mcp-transport/http', {
      method: 'POST',
      headers: buildMarketplaceMcpHeaders(),
      credentials: 'include',
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: `${toolName}-${Date.now()}`,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: input,
        },
      }),
    });
    if (!discoverResponse.ok) throw new Error('Discovery request failed');

    const discoverResult = await discoverResponse.json();
    if (!discoverResult.result || discoverResult.error) {
      throw new Error('Discovery tool returned no result');
    }
    return discoverResult.result;
  };

  const discoveryMessage = (request: MarketplaceDiscoveryRequest, output: unknown, timestamp: number) => ({
    id: `msg-${timestamp}`,
    role: 'assistant',
    parts: [{
      type: 'dynamic-tool',
      toolCallId: `call_${timestamp}`,
      toolName: request.toolName,
      input: request.input,
      state: 'output-available',
      output,
    }],
  } as any);

  const handleSuggestionClick = async (request: MarketplaceDiscoveryRequest) => {
    const threadId = activeThreadIdRef.current;
    const visit = pendingSuggestions.current;
    const isCurrent = () => pendingSuggestions.current === visit && activeThreadIdRef.current === threadId;
    const key = JSON.stringify([threadId, request.toolName, request.input, request.prompt]);
    if (visit.has(key)) return;
    stop();
    if (!isCurrent()) return;
    visit.add(key);
    try {
      const output = await callDiscoveryTool(request);
      if (!isCurrent()) return;
      const timestamp = Date.now();
      setMessages((currentMessages) => !isCurrent() ? currentMessages : [
        ...currentMessages,
        {
          id: `suggestion-${timestamp}`,
          role: 'user',
          parts: [{ type: 'text', text: request.prompt }],
        } as any,
        discoveryMessage(request, output, timestamp),
      ]);
    } catch (error) {
      if (!isCurrent()) return;
      console.error(`[handleSuggestionClick] Error calling ${request.toolName} directly:`, error);
      sendMessage({ text: request.prompt });
    } finally {
      visit.delete(key);
    }
  };

  // When the assistant cannot answer a typed search, search the stores directly so the shopper still
  // gets results. Messages that are not a search keep the error line and its Try again button.
  useEffect(() => {
    if (status !== 'error') return;
    const lastUserIndex = messages.findLastIndex((message) => message.role === 'user');
    const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : null;
    if (!lastUser || directSearchedMessageIdRef.current === lastUser.id) return;
    // A card already answered this message before the failure; leave it alone.
    if (messages.slice(lastUserIndex + 1).some((message) => (message.parts || []).some((part: any) =>
      part?.state === 'output-available' && /^discover/.test(String(part?.toolName || ''))))) return;
    const text = (lastUser.parts || [])
      .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
      .map((part: any) => part.text)
      .join(' ');
    const request = directDiscoveryRequestForUserText(text);
    if (!request) return;
    directSearchedMessageIdRef.current = lastUser.id;
    const threadId = activeThreadIdRef.current;
    setIsSearchingStores(true);
    void (async () => {
      try {
        const output = await callDiscoveryTool(request);
        if (activeThreadIdRef.current !== threadId) return;
        clearError();
        setMessages((currentMessages) => {
          const index = currentMessages.findIndex((message) => message.id === lastUser.id);
          if (index < 0) return currentMessages;
          return [...currentMessages.slice(0, index + 1), discoveryMessage(request, output, Date.now())];
        });
      } catch (error) {
        console.error('[direct store search] failed:', error);
      } finally {
        setIsSearchingStores(false);
      }
    })();
  }, [status, messages, clearError, setMessages]);

  const handleCartSelect = async (storeName: string, storeId: string) => {
    stop();
    const finishFollowingLatest = beginFollowingLatest();

    const buildHeaders = () => buildMarketplaceMcpHeaders(storeId);

    try {
      const cartId = await serializeCartMutation(storeId, async () => {
        const createCartResponse = await fetch('/api/mcp-transport/http', {
          method: 'POST',
          headers: buildHeaders(),
          credentials: 'include',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: `get-or-create-cart-${Date.now()}`,
            method: 'tools/call',
            params: {
              name: 'getOrCreateCart',
              arguments: { storeId, countryCode: 'us' },
            },
          }),
        });
        const createCartResult = await createCartResponse.json();
        const cartChange = applyCartLifecycleFromToolResult(createCartResult);
        const cartData = getMcpToolResultData(createCartResult);
        const resolvedCartId = cartChange?.type === 'saved'
          ? cartChange.cartId
          : typeof (cartData?.cart as { id?: unknown } | undefined)?.id === 'string'
            ? (cartData?.cart as { id: string }).id
            : undefined;

        if (!resolvedCartId) throw new Error('Failed to create or retrieve cart');
        return resolvedCartId;
      });

      const viewCartResponse = await fetch('/api/mcp-transport/http', {
        method: 'POST',
        headers: buildHeaders(),
        credentials: 'include',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `view-cart-${Date.now()}`,
          method: 'tools/call',
          params: {
            name: 'viewCart',
            arguments: { storeId, cartId },
          },
        }),
      });
      const viewCartResult = await viewCartResponse.json();
      if (!viewCartResponse.ok || viewCartResult.error || !viewCartResult.result) {
        throw new Error('Cart could not be displayed');
      }

      const timestamp = Date.now();
      // Dropdown selection is navigation, not chat. Keep one replaceable direct
      // cart view outside the conversation instead of appending synthetic
      // user/assistant messages every time a store is selected.
      setDirectCartMessage({
        id: `direct-cart-${storeId}-${timestamp}`,
        role: 'assistant',
        parts: [{
          type: 'dynamic-tool',
          toolCallId: `direct_cart_${timestamp}`,
          toolName: 'viewCart',
          input: { storeId, cartId },
          state: 'output-available',
          output: viewCartResult.result,
        }],
      });
    } catch (error) {
      console.error('[handleCartSelect] Error:', error);
      setDirectCartMessage({
        id: `direct-cart-error-${storeId}-${Date.now()}`,
        role: 'assistant',
        parts: [{
          type: 'text',
          text: `${storeName} cart could not be opened right now. Please try again.`,
        }],
      });
    } finally {
      finishFollowingLatest();
    }
  };

  const isAiChatReady = aiConfig.enabled && aiConfig.onboarded && selectedMode !== "disabled";
  const showOnboarding = isAiChatReady && messages.length === 0 && !directCartMessage;
  const submitPrompt = () => {
    const nextPrompt = input.trim();
    if (!nextPrompt || isLoading) return;
    sendMessage({ text: nextPrompt });
    setInput("");
  };

  return (
    <div className="flex h-dvh gap-0 overflow-hidden bg-canvas p-0 text-ink sm:p-2.5 lg:pl-0">
      <MarketplaceSidebar
        threads={threads}
        activeThreadId={activeThreadId}
        disabled={isLoading}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onMobileClose={() => setMobileSidebarOpen(false)}
        onNew={() => {
          setMobileSidebarOpen(false);
          handleNewThread();
        }}
        onSelect={(threadId) => {
          setMobileSidebarOpen(false);
          handleThreadSelect(threadId);
        }}
      />

      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex min-h-0 flex-1 gap-2.5">
          <section className="flex min-w-0 flex-1 flex-col overflow-hidden border-0 bg-page shadow-none sm:rounded-[14px] sm:border sm:shadow-card">
            <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-1 sm:h-11 sm:px-2">
              <button
                type="button"
                aria-label="Open sidebar"
                aria-controls="marketplace-sidebar"
                aria-expanded={mobileSidebarOpen}
                title="Open sidebar"
                onClick={() => setMobileSidebarOpen(true)}
                className="flex size-11 shrink-0 items-center justify-center rounded-control text-ink-2 transition-[color,transform] duration-150 hover:text-ink active:scale-[.96] lg:hidden"
              >
                <Menu className="size-5" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-controls="marketplace-sidebar"
                aria-expanded={!sidebarCollapsed}
                title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                onClick={() => setSidebarCollapsed((value) => !value)}
                className="hidden size-6 shrink-0 items-center justify-center text-ink-3 transition-[color,transform] duration-150 hover:text-ink active:scale-[.96] lg:flex"
              >
                {sidebarCollapsed ? <PanelLeftOpen className="size-3.5" strokeWidth={1.8} /> : <PanelLeftClose className="size-3.5" strokeWidth={1.8} />}
              </button>
              {/* Phones: menu, name, carts, new chat. Chats are listed in the menu, so the tab strip starts at sm. */}
              <Link href="/" className="min-w-0 flex-1 truncate font-[family-name:var(--font-brand)] text-[15px] text-ink sm:hidden">the / marketplace</Link>
              <div className="mx-1 hidden h-5 w-px shrink-0 bg-line sm:block" aria-hidden="true" />
              <CartsDropdown cartIds={cartIdsState} onCartSelect={handleCartSelect} disabled={isLoading} />
              <button
                type="button"
                aria-label="New chat"
                disabled={isLoading}
                onClick={handleNewThread}
                className="flex size-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:text-ink disabled:opacity-40 sm:hidden"
              >
                <SquarePen className="size-[18px]" strokeWidth={1.8} />
              </button>
              <div className="mx-1 hidden h-5 w-px shrink-0 bg-line sm:block" aria-hidden="true" />
              <ChatThreadTabs
                className="hidden sm:flex"
                threads={threads}
                activeThreadId={activeThreadId}
                disabled={isLoading}
                onSelect={handleThreadSelect}
                onClose={handleThreadClose}
                onNew={handleNewThread}
              />
            </div>

            {isAiChatReady ? (
              <>
                <div id="marketplace-chat-panel" role="tabpanel" className="relative min-h-0 flex-1">
                  {showOnboarding ? (
                    <div className="h-full overflow-y-auto" data-welcome>
                      <div className="mx-auto flex min-h-full max-w-[720px] flex-col justify-center px-4 py-10 sm:px-8">
                        <h1 className="tracking-[-0.02em] text-ink">
                          <span className="block text-[22px] font-normal text-ink-3 sm:text-[26px]">Hello Stranger,</span>
                          <span className="block text-[22px] font-normal sm:text-[26px]">Welcome to the only marketplace you&apos;ll ever need.</span>
                        </h1>

                        <form
                          onSubmit={(event) => { event.preventDefault(); submitPrompt(); }}
                          className="relative mt-7"
                        >
                          <div className="chat-input-grain relative isolate flex flex-col gap-2.5 overflow-hidden rounded-[22px] border border-line bg-surface p-3.5 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-line-strong focus-within:shadow-raised">
                            <textarea
                              value={input}
                              onChange={(event) => setInput(event.target.value)}
                              onKeyDown={handleKeyDown}
                              onBlur={saveCurrentThread}
                              placeholder="What are you looking for..."
                              aria-label="Prompt"
                              disabled={isLoading}
                              rows={2}
                              className="min-h-[68px] w-full resize-none bg-transparent px-2 py-2 text-[16px] leading-6 text-ink outline-none [overflow-wrap:anywhere] placeholder:text-ink-3 disabled:opacity-40"
                            />
                            <div className="flex items-center justify-between gap-1">
                              <div>
                                <ModeSplitButton
                                  disabled={isLoading}
                                  onSettingsClick={() => setShowSettingsDialog(true)}
                                  sharedKeys={sharedKeys}
                                  showModelLabelOnMobile
                                />
                              </div>
                              <Button
                                type="submit"
                                size="icon"
                                disabled={isLoading || !input.trim()}
                                aria-label="Send message"
                                className="size-9 rounded-control pointer-coarse:size-11"
                              >
                                <ArrowUp className="size-4" strokeWidth={2.4} />
                              </Button>
                            </div>
                          </div>
                        </form>

                        <div className="mt-6 flex flex-col items-start">
                          <PromptSuggestions
                            onSuggestionClick={handleSuggestionClick}
                            footerAction={(
                              <Link href="/ethos" className="flex items-center gap-2 py-1 transition-colors duration-150 hover:text-ink">
                                The future of e-commerce is open and agentic
                                <ArrowRight className="size-[13px] translate-y-px" />
                              </Link>
                            )}
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <ChatContainerRoot contextRef={chatScrollContextRef} className="relative h-full min-h-0">
                      <ChatContainerContent className="mx-auto flex w-full max-w-[760px] flex-col px-3 pb-3 pt-4 sm:px-6">
                        <div className="w-full space-y-2.5">
                          {messages.map((message, index) => (
                            <AIMessage
                              key={message.id || index}
                              message={message}
                              isLoading={isLoading}
                              status={status}
                              isLatestMessage={index === messages.length - 1 && !directCartMessage}
                              sendMessage={sendMessage as any}
                              stop={stop}
                              setMessages={setMessages}
                              messages={messages}
                              beginFollowingLatest={beginFollowingLatest}
                            />
                          ))}
                          {directCartMessage ? (
                            <AIMessage
                              key={directCartMessage.id}
                              message={directCartMessage}
                              isLoading={false}
                              status="ready"
                              isLatestMessage
                              sendMessage={sendMessage as any}
                              stop={stop}
                              setMessages={setMessages}
                              messages={messages}
                              beginFollowingLatest={beginFollowingLatest}
                              hideToolInvocation
                              onPromptAction={() => { endDiscoveryVisit(); setDirectCartMessage(null); }}
                            />
                          ) : null}
                          {isLoading && messages.length > 0 && messages[messages.length - 1].role === "user" ? (
                            <LoadingState label="Thinking" variant="Drive" />
                          ) : null}
                          {status === "error" && chatError && !isSearchingStores ? (
                            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-red-tint px-3 py-2 text-[13px] text-red">
                              <span>The assistant could not answer. Nothing was ordered or charged.</span>
                              <Button type="button" variant="outline" size="sm" onClick={() => regenerate()}>Try again</Button>
                            </div>
                          ) : null}
                        </div>
                        <ChatContainerScrollAnchor />
                        <div className="absolute bottom-2 right-2"><ScrollButton /></div>
                      </ChatContainerContent>
                    </ChatContainerRoot>
                  )}
                </div>

                {!showOnboarding ? (
                  <form
                    onSubmit={(event) => { event.preventDefault(); submitPrompt(); }}
                    className="mx-auto w-full max-w-[760px] shrink-0 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-6"
                  >
                    <div className="chat-input-grain relative isolate flex cursor-text flex-col gap-2.5 border-t border-line bg-page p-3 transition-[border-color,box-shadow] duration-150 focus-within:border-line-strong sm:rounded-[18px] sm:border sm:bg-surface sm:shadow-card sm:focus-within:shadow-raised">
                      <textarea
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                        onKeyDown={handleKeyDown}
                        onBlur={saveCurrentThread}
                        placeholder="What are you looking for..."
                        disabled={isLoading}
                        rows={2}
                        className="min-h-10 w-full resize-none bg-transparent px-1 text-[16px] leading-[1.4] text-ink outline-none placeholder:text-ink-3 disabled:opacity-40"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <ModeSplitButton
                            disabled={isLoading}
                            onSettingsClick={() => setShowSettingsDialog(true)}
                            sharedKeys={sharedKeys}
                            showModelLabelOnMobile
                          />
                        </div>
                        <Button type="submit" size="icon" disabled={isLoading || !input.trim()} aria-label="Send message" className="size-9 rounded-control pointer-coarse:size-11">
                          <ArrowUp className="size-4" strokeWidth={2.4} />
                        </Button>
                      </div>
                    </div>
                  </form>
                ) : null}
              </>
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center p-4">
                <ChatUnactivatedState userName={user?.name} onActivate={handleActivationOpen} />
              </div>
            )}
          </section>
        </div>
      </div>

      {dialogsUsed ? (
        <>
      <AIActivationDialog open={showActivationDialog} onOpenChange={setShowActivationDialog} onComplete={handleActivationComplete} sharedKeysStatus={sharedKeysStatus} />
      <AISettingsDialog open={showSettingsDialog} onOpenChange={setShowSettingsDialog} onSave={handleSettingsSave} sharedKeysStatus={sharedKeysStatus} />
        </>
      ) : null}
    </div>
  );
}
