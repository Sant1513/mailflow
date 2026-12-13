/**
 * lib/metrics: THE metric dictionary (dashboard audit, Package B, doc 04). One function per KPI.
 * Tiles, charts, drills, exports and reports import from here; nothing else defines "opened", "replied",
 * "bounced", "unsubscribed", "needs reply" or "first response".
 *
 *   unsubscribes   unsubscribedCount, bouncedAddressesBlockedCount, suppressionWhere
 *   engagement     campaignEngagement, campaignEngagementByCampaign, campaignOutcomeIds, campaignOpenHits, repliedConversationIds, engagementCohortSql
 *   funnel         campaignFunnel, funnelSlices
 *   replies        repliesByChannel, replyMessageWhere
 *   conversations  conversationBuckets, conversationBucketWhere, resolutionRate, VISIBLE_CONVERSATION
 *   responseTimes  responseTimes, responseTimesByAssignee, responseRecords, responseConversationIds, summariseResponses
 *   recruiter      recruiterCountsByBlast, recruiterEngagement, RECRUITER_VOCABULARY
 *   deliverability deliverabilityByChannel
 *   userEmails     emailsSentByUser
 */
export * from '@/lib/metrics/types';
export * from '@/lib/metrics/unsubscribes';
export * from '@/lib/metrics/engagement';
export * from '@/lib/metrics/funnel';
export * from '@/lib/metrics/replies';
export * from '@/lib/metrics/conversations';
export * from '@/lib/metrics/responseTimes';
export * from '@/lib/metrics/recruiter';
export * from '@/lib/metrics/deliverability';
export * from '@/lib/metrics/userEmails';
export * from '@/lib/metrics/changes';
