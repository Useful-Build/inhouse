// A conversation as this build reads it, stored or live. A tab left open across a deploy (or a rollback) can be answered with a
// message part this build has no schema for: that part becomes an `unknown` one, which the thread draws as "Reload to
// see this part", so the rest of the task still opens. Types only: the parsing is in http/schemas.ts.
import type * as chat from '../../shared/contract/chat'
import type * as chats from '../../shared/contract/chats'
import type * as routines from '../../shared/contract/routines'
import type * as events from '../../shared/contract/run-event'
import type * as runs from '../../shared/contract/runs'

/** A part of a type this build doesn't know. */
export interface UnknownPart { type: 'unknown' }
export type MessagePart = chat.MessagePart | UnknownPart

type ReadParts<M> = M extends { role: 'agent'; part: chat.MessagePart } ? Omit<M, 'part'> & { part: MessagePart } : M
export type ChatMessage = ReadParts<chat.ChatMessage>
export type StoredMessage = ReadParts<chats.StoredMessage>
export type ChatPage = Omit<chats.ChatPage, 'messages'> & { messages: StoredMessage[] }
export type RoutineRunChat = Omit<routines.RoutineRunChat, 'messages'> & { messages: StoredMessage[] }

type ReadEvent<E> = E extends { type: 'part' } ? Omit<E, 'part'> & { part: MessagePart } : E
export type ChatEvent = ReadEvent<runs.ChatEvent>
export type RunEvent = ChatEvent
export type RunFrame = Omit<events.RunFrame, 'event'> & { event: ChatEvent }
