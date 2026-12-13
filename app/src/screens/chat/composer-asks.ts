// Whether this page has a composer to ask an open question (ComposerQuestion.tsx). A chat has one, so its thread draws
// nothing for an open question; a routine run's page (RoutineRun.tsx) has none, so the question's card is drawn there,
// where the person it was asked of can answer it.
import { createContext } from 'react'

export const ComposerAsksContext = createContext(true)
