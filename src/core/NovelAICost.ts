import { z } from 'zod'
import type { GenerationSettings } from './model'

const subscription = z.object({
  active: z.boolean().optional(),
  tier: z.number().int().nonnegative().optional(),
  trainingStepsLeft: z.union([z.number().nonnegative(), z.object({
    fixedTrainingStepsLeft: z.number().nonnegative().optional(),
    purchasedTrainingSteps: z.number().nonnegative().optional(),
  })]).optional(),
  usage: z.object({ percent: z.number(), isNegative: z.boolean().optional() }).optional(),
})

export interface NovelAIAccount {
  tier?: number
  active?: boolean
  anlas?: number
  usagePercent?: number
}

export function parseNovelAIAccount(data: unknown): NovelAIAccount {
  const value = subscription.parse(data && typeof data === 'object' && 'subscription' in data ? data.subscription : data)
  const credits = value.trainingStepsLeft
  const fixed = typeof credits === 'object' ? credits.fixedTrainingStepsLeft : undefined
  const purchased = typeof credits === 'object' ? credits.purchasedTrainingSteps : undefined
  return {
    tier: value.tier, active: value.active,
    anlas: typeof credits === 'number' ? credits
      : fixed === undefined && purchased === undefined ? undefined : (fixed ?? 0) + (purchased ?? 0),
    usagePercent: value.usage ? value.usage.isNegative ? 0 : Math.max(0, Math.min(100, value.usage.percent)) : undefined,
  }
}

export function opusEligible(settings: GenerationSettings) {
  return settings.imageMode === 'text' && settings.width * settings.height <= 1_048_576 && settings.steps <= 28
}

export function hasOpusUsage(account?: NovelAIAccount) {
  return account?.active === true && account.tier === 3 && (account.usagePercent ?? 0) > 0
}

export function estimateNovelAI(settings: GenerationSettings, count: number, account?: NovelAIAccount) {
  const pixels = Math.max(65_536, settings.width * settings.height)
  const base = Math.ceil(pixels * (0.000002951823174884865
    + 0.0000005753298233447344 * settings.steps / (settings.model.endsWith('-medium') ? 1.06521739 : 1)))
  const strength = settings.imageMode === 'text' ? 1 : settings.imageStrength
  const maximum = count * Math.min(140, Math.max(2, Math.ceil(base * 1.5 * strength)))
  return { minimum: opusEligible(settings) && hasOpusUsage(account) ? 0 : maximum, maximum }
}
