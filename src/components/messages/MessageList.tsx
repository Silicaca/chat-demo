import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion, useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import type { Message, Session } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
// 仅限制页面挂载的消息，不改变历史记录、分支或 API 请求上下文。
const INITIAL_MESSAGES = 200
const OLDER_BATCH = 100
const LOAD_OLDER_THRESHOLD = 80
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const messages = useMemo(() => getVisibleMessages(session), [session])
  const [history, setHistory] = useState({ sessionId: session.id, count: INITIAL_MESSAGES })
  const visibleCount = history.sessionId === session.id ? history.count : INITIAL_MESSAGES
  if (history.sessionId !== session.id) {
    setHistory({ sessionId: session.id, count: INITIAL_MESSAGES })
  }
  const startIndex = Math.max(0, messages.length - visibleCount)
  const displayedMessages = messages.slice(startIndex)
  const olderAnchorRef = useRef<{
    sessionId: string
    element: Element
    top: number
  } | null>(null)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  // 向上翻到顶部时分批挂载旧消息；按钮是滚动触发不可用时的后备入口。
  const loadOlder = useCallback(() => {
    const scroll = scrollRef.current
    const content = contentRef.current
    // 第一项是加载按钮，第二项是当前最早的一条消息。
    const element = content?.children[1]
    if (!scroll || !element || startIndex === 0 || olderAnchorRef.current) {
      return
    }
    olderAnchorRef.current = {
      sessionId: session.id,
      element,
      top: element.getBoundingClientRect().top,
    }
    stickyRef.current = false
    setHistory((current) => ({
      sessionId: session.id,
      count: Math.min(messages.length, current.count + OLDER_BATCH),
    }))
  }, [messages.length, session.id, startIndex])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom])

  // 插入旧消息后把原来看到的消息恢复到同一屏幕位置，避免突然跳到顶部。
  useLayoutEffect(() => {
    const anchor = olderAnchorRef.current
    const scroll = scrollRef.current
    olderAnchorRef.current = null
    if (anchor && scroll && anchor.sessionId === session.id && anchor.element.isConnected) {
      scroll.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top
      scrollTopRef.current = scroll.scrollTop
    }
  }, [session.id, visibleCount])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
      // 若切换到一条更长的历史分支，确保原版的分支选择器仍可见。
      const next = useChatStore.getState().sessionCache[session.id]
      if (next) {
        const path = getVisibleMessages(next)
        const index = path.findIndex((message) => message.id === messageId)
        if (index >= 0) {
          setHistory((current) => ({
            sessionId: session.id,
            count: Math.max(current.count, path.length - index),
          }))
        }
      }
    },
    [session.id, streaming]
  )

  // 分页触发独立监听，不因每次流式正文更新而重置原版的滚动位置。
  useEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    let previousTop = el.scrollTop
    const onHistoryScroll = () => {
      const top = el.scrollTop
      if (top < previousTop && top <= LOAD_OLDER_THRESHOLD) {
        loadOlder()
      } else if (
        top > previousTop &&
        el.scrollHeight - top - el.clientHeight < STICKY_THRESHOLD &&
        visibleCount > INITIAL_MESSAGES &&
        !olderAnchorRef.current &&
        !restoreScrollRef.current
      ) {
        // 回到最新消息后释放已展开的历史 DOM；所有历史数据仍保留。
        stickyRef.current = true
        setHistory({ sessionId: session.id, count: INITIAL_MESSAGES })
      }
      previousTop = top
    }
    el.addEventListener('scroll', onHistoryScroll, { passive: true })
    return () => el.removeEventListener('scroll', onHistoryScroll)
  }, [isMobile, loadOlder, session.id, visibleCount])

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    const onScroll = () => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
        <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {startIndex > 0 ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '16px 0' }}>
                <Button variant="outlined" size="s" onClick={loadOlder}>
                  {locale === 'zh-CN'
                    ? `加载更早的消息（剩余 ${startIndex} 条）`
                    : `Load older messages (${startIndex} remaining)`}
                </Button>
              </div>
            ) : null}
            {displayedMessages.map((message, index) =>
              message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={startIndex + index === 0}
                  isLast={startIndex + index === lastIndex || startIndex + index === lastIndex - 1}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              ) : (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={startIndex + index === lastIndex}
                  streaming={streaming && startIndex + index === lastIndex}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              )
            )}
          </div>
        </div>
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
