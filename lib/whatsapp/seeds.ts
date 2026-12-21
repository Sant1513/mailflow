import type { CampaignInput } from '@/lib/whatsapp/campaign';
import type { CampaignParam } from '@/lib/whatsapp/values';
import { blankParam } from '@/lib/whatsapp/values';

/**
 * The three campaigns the owner already uses, with the approved WhatsApp texts as they appear in AiSensy (docs/whatsapp-sender/DESIGN.md, 6.6).
 * They are added with one click on an empty Campaigns page, as Not tested yet: the owner's first test message proves each AiSensy name.
 * The categories are the safe assumptions of the design (Opt in = Marketing, the other two = Utility); the editor changes them.
 */
const P = (n: number, col: string, label: string, example: string, o: Partial<CampaignParam> = {}): CampaignParam => ({ ...blankParam(n), col, label, example, ...o });

export const APPROVED_CAMPAIGNS: CampaignInput[] = [
  {
    name: 'Prep call',
    sheetName: 'Prep Call',
    providerCampaignName: 'prepcall_1',
    providerTemplate: 'prepcall_1',
    category: 'UTILITY',
    keyMode: 'DEFAULT',
    endpoint: null,
    userName: null,
    source: 'new-landing-page form',
    tagSend: false,
    repeatDays: 0,
    language: 'en',
    header: 'Mandatory Prep call',
    footer: 'Masai Placements',
    buttonText: 'Okay! i will Join on Time',
    bodyText: 'Hi {{1}},\nWe have scheduled a mandatory preparation call.\n\nCompany: {{2}}\nDate: {{3}}\nTime: {{4}}\nZoom Link: {{5}}\n\nYour participation is important. Please join on time.',
    params: [
      P(1, 'Name', 'Name', 'Asha Verma', { alias: 'Full name, Student' }),
      P(2, 'Company', 'Company', 'Acme Labs'),
      P(3, 'Date', 'Date', '21-12-2026'),
      P(4, 'Time', 'Time', '6:45 PM - 7:30 PM'),
      P(5, 'Link', 'Zoom link', 'https://example.com/zoom/001', { fmt: 'url', alias: 'Zoom Link' }),
    ],
  },
  {
    name: 'Interview scheduled',
    sheetName: 'Interview scheduled',
    providerCampaignName: 'interviewschedueled_2',
    providerTemplate: 'interviewscheduled_2',
    category: 'UTILITY',
    keyMode: 'DEFAULT',
    endpoint: null,
    userName: null,
    source: 'new-landing-page form',
    tagSend: false,
    repeatDays: 0,
    language: 'en',
    header: null,
    footer: 'Masai Placements',
    buttonText: 'Okay! i will Join on Time',
    bodyText: 'Hi {{1}},\nYour interview with {{2}} has been scheduled.\n\nDate: {{3}}\nTime: {{4}}\n\nPlease check your calendar or email for the official invitation.\n\nYour presence is important to complete the interview process. Kindly be on time.',
    params: [P(1, 'Name', 'Name', 'Isha Patel'), P(2, 'Company', 'Company', 'Globex'), P(3, 'Date', 'Date', '22-12-2026'), P(4, 'Time', 'Time', '11:00 AM - 11:45 AM')],
  },
  {
    name: 'Opt in',
    sheetName: 'Opt in',
    providerCampaignName: 'Opt in',
    providerTemplate: 'optin_8',
    category: 'MARKETING',
    keyMode: 'DEFAULT',
    endpoint: null,
    userName: null,
    source: 'new-landing-page form',
    tagSend: false,
    repeatDays: 7,
    language: 'en',
    header: null,
    footer: null,
    buttonText: 'Sure ! will Check',
    bodyText: 'Hello {{1}},\n\nThere\u2019s a notification regarding {{2}}.\n\nRole: {{3}}\nLocation(s): {{4}}\n\nReview your email for details.\n\nTo proceed, confirm here: {{5}}\n\n\u2013 Masai Placements',
    params: [
      P(1, 'Name', 'Name', 'Asha Verma'),
      P(2, 'Company', 'Company line', 'Acme Labs', { prefix: 'New Opportunity from - ' }),
      P(3, 'Role', 'Role', 'INSTRUCTIONAL_ASSOCIATE'),
      P(4, 'Location', 'Location', 'Bengaluru'),
      P(5, 'Link', 'Confirm link', 'https://example.com/confirm/101', { fmt: 'url' }),
    ],
  },
];
