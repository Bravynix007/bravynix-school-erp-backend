import { formatDay } from '../../common/time/format-day.js';
import type { NoticeCatalogue } from './notice-templates.js';

const MONTHS = [
  'జనవరి',
  'ఫిబ్రవరి',
  'మార్చి',
  'ఏప్రిల్',
  'మే',
  'జూన్',
  'జూలై',
  'ఆగస్టు',
  'సెప్టెంబర్',
  'అక్టోబర్',
  'నవంబర్',
  'డిసెంబర్',
];

const day = (date: string): string => formatDay(date, MONTHS);

/** "X నుండి Y వరకు", both ends of a stretch of days. */
const stretch = (start: string, end: string): string => `${day(start)} నుండి ${day(end)} వరకు`;

/** The one day, or the stretch from the first to the last. */
const days = (start: string, end: string): string =>
  start === end ? day(start) : stretch(start, end);

function reportReason(reason: number): string {
  switch (reason) {
    case 1:
      return 'తప్పు సమాధానం';
    case 2:
      return 'అనుమానాస్పదం లేదా సురక్షితం కాదు';
    default:
      return 'ఇతరం';
  }
}

const PAPER_CHANGE = { added: 'జోడించబడింది', changed: 'మార్చబడింది', removed: 'తీసివేయబడింది' };

export const TELUGU_NOTICES: NoticeCatalogue = {
  'attendance.absent': ({ firstName, date }) => ({
    title: 'గైర్హాజరు నమోదైంది',
    body: `${day(date)}న ${firstName} గైర్హాజరైనట్లు నమోదైంది.`,
  }),
  'diary.entry': ({ subjectName, date }) => ({
    title: 'కొత్త డైరీ నమోదు',
    body: `${subjectName}: ${day(date)} డైరీ నమోదు.`,
  }),
  'fees.due_soon': ({ studentName, dueDate }) => ({
    title: 'ఫీజు గడువు దగ్గరపడింది',
    body: `${studentName} ఫీజు చెల్లించడానికి చివరి తేదీ ${day(dueDate)}.`,
  }),
  'fees.due_today': ({ studentName }) => ({
    title: 'ఈ రోజే ఫీజు చివరి తేదీ',
    body: `${studentName} ఫీజు చెల్లించడానికి ఈ రోజే చివరి తేదీ.`,
  }),
  'fees.overdue': ({ studentName, dueDate }) => ({
    title: 'ఫీజు గడువు దాటింది',
    body: `${studentName} ఫీజు చివరి తేదీ ${day(dueDate)}, ఇంకా చెల్లించలేదు.`,
  }),
  'fees.payment_recorded': ({ studentName }) => ({
    title: 'చెల్లింపు అందింది',
    body: `${studentName} ఫీజు చెల్లింపు నమోదైంది. రసీదు "ఫీజులు"లో సిద్ధంగా ఉంది.`,
  }),
  'fees.overdue_list': ({ students }) => ({
    title: 'గడువు దాటిన ఫీజులు',
    body: `${students.toString()} ${students === 1 ? 'విద్యార్థి' : 'మంది విద్యార్థుల'} ఫీజు గడువు దాటింది.`,
  }),
  'events.notice': ({ change, isHoliday, title, startDate, endDate, venue }) => {
    const created = isHoliday ? 'సెలవు' : 'కొత్త కార్యక్రమం';
    const lead = { created, updated: 'మార్పు', cancelled: 'సెలవు రద్దు' }[change];
    const when = days(startDate, endDate);
    const holiday = startDate === endDate ? `${when}న` : when;
    return {
      title: `${lead}: ${title}`,
      body:
        change === 'cancelled'
          ? `మీ బిడ్డకు ${holiday} ఉన్న సెలవు రద్దయింది.`
          : venue === null
            ? when
            : `${when}, వేదిక: ${venue}`,
    };
  },
  'exams.datesheet_published': ({ examName, startDate, endDate }) => ({
    title: 'డేట్‌షీట్ ప్రచురించబడింది',
    body: `${examName}: ${days(startDate, endDate)}.`,
  }),
  'exams.datesheet_paper': ({ examName, subjectName, change }) => ({
    title: 'డేట్‌షీట్ మారింది',
    body: `${examName}: ${subjectName} పేపర్ ${PAPER_CHANGE[change]}.`,
  }),
  'exams.result_published': ({ examName }) => ({
    title: 'పరీక్ష ఫలితం ప్రచురించబడింది',
    body: `${examName}: ఫలితం వచ్చింది.`,
  }),
  'exams.marks_sheet': ({ event, examName, subjectName, sectionLabel }) => ({
    title: event === 'submitted' ? 'మార్కులు సమర్పించబడ్డాయి' : 'మార్కులు మార్చబడ్డాయి',
    body: `${examName}: సెక్షన్ ${sectionLabel} ${subjectName} మార్కులు ${
      event === 'submitted' ? 'పరిశీలన కోసం సమర్పించబడ్డాయి' : 'సమర్పించిన తర్వాత మార్చబడ్డాయి'
    }.`,
  }),
  'billing.due_raised': ({ institutionName }) => ({
    title: 'కొత్త ప్లాట్‌ఫారమ్ బకాయి',
    body: `${institutionName}కు ప్లాట్‌ఫారమ్ బకాయి వేశారు. చూడటానికి "ప్లాట్‌ఫారమ్ బకాయిలు" తెరవండి.`,
  }),
  'ai.cap': ({ institutionName, reached }) =>
    reached
      ? {
          title: 'సహాయకుడి పరిమితి పూర్తయింది',
          body: `వచ్చే నెల వరకు ${institutionName}లోని తల్లిదండ్రులు సహాయకుడిని ఇంకా ప్రశ్నలు అడగలేరు. పరిమితి పెంచాలంటే BravyNixను అడగండి.`,
        }
      : {
          title: 'సహాయకుడి వాడకం పరిమితిలో 80%కు చేరింది',
          body: `${institutionName}లో సహాయకుడిని అడిగిన ప్రశ్నలు ఈ నెల పరిమితిలో 80%కు చేరాయి.`,
        },
  'ai.report': ({ institutionName, reason }) => ({
    title: 'సహాయకుడి సమాధానంపై ఫిర్యాదు',
    body: `${institutionName}లో తల్లిదండ్రులలో ఒకరు సహాయకుడి సమాధానంపై ఫిర్యాదు చేశారు (${reportReason(reason)}). చూడటానికి "AI ఫిర్యాదులు" తెరవండి.`,
  }),
  'admissions.follow_up': ({ studentName }) => ({
    title: 'ఈ రోజు ప్రవేశ ఫాలో-అప్',
    body: `${studentName} ప్రవేశ విచారణపై ఫాలో-అప్ చేయండి.`,
  }),
  'people.admin_access': ({ granted, institutionName }) => {
    const school = institutionName || 'పాఠశాల';
    return granted
      ? { title: 'అడ్మిన్ హక్కు ఇవ్వబడింది', body: `ఇప్పుడు మీరు ${school} అడ్మిన్.` }
      : { title: 'అడ్మిన్ హక్కు తీసివేయబడింది', body: `మీరు ఇకపై ${school} అడ్మిన్ కాదు.` };
  },
};
