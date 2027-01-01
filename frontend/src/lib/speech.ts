import type { SupportedLanguage } from '../context/AppSettingsContext';
import type { DemoDose } from '../data/demoDoses';
import type { SafetyCheckResponse, SafetyReason } from './safetyApi';
import {
  getTranslation,
  translateFoodNote,
  translateOverallSafetyMessage,
  translateSafetyReason,
} from '../i18n';
import { formatMedicineForSpeech } from '../i18n/speechMedicineNames';
import {
  getNoVoiceMessage,
  LANGUAGE_ENGLISH_NAMES,
  LANGUAGE_LOCALE_MAP,
  pickBestHumanVoice,
  scoreVoiceNaturalness,
  splitIntoSentences,
} from './speechVoice';

export {
  getNoVoiceMessage,
  LANGUAGE_ENGLISH_NAMES,
  LANGUAGE_LOCALE_MAP,
  pickBestHumanVoice,
  scoreVoiceNaturalness,
  splitIntoSentences,
};

/**
 * Waits for browser speechSynthesis voices via the voiceschanged event
 * before choosing a voice (with a 1.5s fallback timeout).
 */
export function waitForVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve([]);
  }

  const existing = window.speechSynthesis.getVoices();
  if (existing.length > 0) {
    return Promise.resolve(existing);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.removeEventListener('voiceschanged', handleChanged);
      window.clearTimeout(timer);
      resolve(window.speechSynthesis.getVoices());
    };
    const handleChanged = () => finish();
    const timer = window.setTimeout(finish, 1500);
    window.speechSynthesis.addEventListener('voiceschanged', handleChanged);
  });
}

let activeSpeechRunId = 0;
let activePauseTimer: number | null = null;

export function stopSpeaking(): void {
  activeSpeechRunId += 1;
  if (activePauseTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(activePauseTimer);
    activePauseTimer = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export interface SpeakOutcome {
  started: boolean;
  reason?: 'unsupported' | 'no-voice';
  voiceName?: string;
}

const SENTENCE_PAUSE_MS = 240;

/**
 * Speaks short data-driven text in the requested language.
 * Always waits for voiceschanged, sets both utterance.lang and utterance.voice,
 * uses rate 0.9 and pitch 1.0 with short pauses between sentences,
 * stops any speech already playing before starting,
 * and never speaks if no matching voice exists for that language.
 */
export async function speakShortText({
  text,
  language,
  onStart,
  onEnd,
  onError,
}: {
  text: string;
  language: SupportedLanguage;
  onStart?: (voiceName: string) => void;
  onEnd?: () => void;
  onError?: () => void;
}): Promise<SpeakOutcome> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { started: false, reason: 'unsupported' };
  }

  // Stop any speech already playing before starting
  stopSpeaking();
  const runId = activeSpeechRunId;

  const voices = await waitForVoices();
  if (runId !== activeSpeechRunId) {
    return { started: false };
  }

  const chosen = pickBestHumanVoice(voices, language);
  if (!chosen) {
    return { started: false, reason: 'no-voice' };
  }

  const sentences = splitIntoSentences(text);
  if (sentences.length === 0) {
    onEnd?.();
    return { started: false };
  }

  const targetLang = chosen.lang || LANGUAGE_LOCALE_MAP[language];
  onStart?.(chosen.name);

  const speakIndex = (idx: number) => {
    if (runId !== activeSpeechRunId) return;
    if (idx >= sentences.length) {
      onEnd?.();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(sentences[idx]);
    utterance.voice = chosen;
    utterance.lang = targetLang;
    utterance.rate = 0.9;
    utterance.pitch = 1.0;

    utterance.onend = () => {
      if (runId !== activeSpeechRunId) return;
      if (idx + 1 >= sentences.length) {
        onEnd?.();
        return;
      }
      activePauseTimer = window.setTimeout(() => {
        activePauseTimer = null;
        speakIndex(idx + 1);
      }, SENTENCE_PAUSE_MS);
    };

    utterance.onerror = (event) => {
      if (runId !== activeSpeechRunId) return;
      // Ignore intentional cancellation errors triggered by Stop
      const errCode = (event as SpeechSynthesisErrorEvent | undefined)?.error;
      if (errCode === 'canceled' || errCode === 'interrupted') return;
      onError?.();
    };

    window.speechSynthesis.speak(utterance);
  };

  speakIndex(0);
  return { started: true, voiceName: chosen.name };
}

/**
 * Builds 1 short sentence for a single dose:
 * "[Name], it is time for [medicine], [food instruction]."
 */
export function buildDoseSpeechText(
  personName: string,
  dose: DemoDose,
  language: SupportedLanguage,
): string {
  const t = getTranslation(language);
  const medSpoken = formatMedicineForSpeech(dose.medicineName, language);
  const food = translateFoodNote(dose.foodInstruction, t);

  if (language === 'hi') {
    return `${personName}, ${medSpoken} लेने का समय है, ${food}।`;
  }
  if (language === 'mr') {
    return `${personName}, ${medSpoken} घेण्याची वेळ झाली आहे, ${food}.`;
  }
  return `${personName}, it is time for ${medSpoken}, ${food}.`;
}

/**
 * Builds at most 2 short sentences for a single warning (What + What to do).
 */
export function buildWarningSpeechText(
  reason: SafetyReason,
  backendReachable: boolean,
  language: SupportedLanguage,
): string {
  const t = getTranslation(language);
  const spokenMeds = reason.medicines.map((m) => formatMedicineForSpeech(m, language));
  const localized = translateSafetyReason(
    { ...reason, medicines: spokenMeds },
    backendReachable,
    t,
  );
  return `${localized.title}. ${localized.what} ${localized.whatToDo}`;
}

/**
 * Builds the next-dose + urgent warning spoken summary from data ONLY (max 3 short sentences).
 */
export function buildNextDoseAndWarningSpeech(
  personName: string,
  nextDose: DemoDose | null,
  safetyResult: SafetyCheckResponse | null,
  language: SupportedLanguage,
): string {
  const t = getTranslation(language);
  const parts: string[] = [];

  if (nextDose) {
    parts.push(buildDoseSpeechText(personName, nextDose, language));
  } else {
    parts.push(t.today.speechSummaryAllDone(personName));
  }

  if (safetyResult && safetyResult.status !== 'green' && safetyResult.reasons.length > 0) {
    const urgent =
      safetyResult.reasons.find((r) => r.severity === 'red') ??
      safetyResult.reasons.find((r) => r.severity === 'yellow') ??
      safetyResult.reasons[0];

    const spokenMeds = urgent.medicines.map((m) => formatMedicineForSpeech(m, language));
    const localized = translateSafetyReason(
      { ...urgent, medicines: spokenMeds },
      safetyResult.backendReachable,
      t,
    );
    parts.push(`${localized.what} ${localized.whatToDo}`);
  }

  return parts.join(' ');
}

export interface PageSpeechInput {
  pathname: string;
  language: SupportedLanguage;
  personName: string;
  isGuestDemo: boolean;
  nextDose: DemoDose | null;
  remainingDosesCount: number;
  takenDosesCount: number;
  totalDosesCount: number;
  medicines: string[];
  allergies: string[];
  conditions: string[];
  bloodGroup: string;
  safetyResult: SafetyCheckResponse | null;
  familyCount: number;
  missedAlertsCount: number;
  weeklyAdherencePercent: number;
  matchingDoctorsCount?: number | null;
  historyOnTimePercent?: number | null;
  historyCurrentStreak?: number | null;
  historyTotalLogs?: number | null;
  doctorWorkspaceStatus?: string | null;
  doctorIncomingCount?: number | null;
  adminPendingCount?: number | null;
}

/**
 * Builds a concise 3-to-6 sentence script for the current page from its real data and title.
 * Never reads raw DOM text or top-bar menu links, and keeps medicine names in local script.
 */
export function buildPageSpeechScript(input: PageSpeechInput): string {
  const { pathname, language, personName } = input;
  const t = getTranslation(language);
  const speakMed = (name: string) => formatMedicineForSpeech(name, language);
  const spokenMedList = input.medicines.slice(0, 4).map(speakMed).join(', ');
  const urgentReason =
    input.safetyResult?.reasons.find((r) => r.severity === 'red') ??
    input.safetyResult?.reasons.find((r) => r.severity === 'yellow') ??
    input.safetyResult?.reasons[0] ??
    null;

  const isHi = language === 'hi';
  const isMr = language === 'mr';

  // 1. Landing page
  if (pathname === '/') {
    if (isHi) {
      return 'पैरासिटामोल परिवार की दवाइयों की सुरक्षा और समय पर याद दिलाने का ऐप है। यह तय मेडिकल नियमों से दवाइयों की जाँच करता है और दवा छूटने पर देखभाल करने वाले को बताता है। आप बिना साइन-इन किए डेमो डेटा देख सकते हैं या अपने खाते से जुड़ सकते हैं। यह केवल जानकारी के लिए है और डॉक्टर की सलाह की जगह नहीं लेता।';
    }
    if (isMr) {
      return 'पॅरासिटामॉल हे कुटुंबाच्या औषधांची सुरक्षितता तपासण्यासाठी आणि वेळेवर आठवण करून देण्यासाठी अ‍ॅप आहे. हे निश्चित वैद्यकीय नियमांनी औषधांची तपासणी करते आणि डोस चुकल्यास काळजीवाहकाला कळवते. तुम्ही साइन-इन न करता नमुना डेटा पाहू शकता किंवा खाते तयार करू शकता. ही केवळ माहिती आहे आणि डॉक्टरांच्या सल्ल्याचा पर्याय नाही.';
    }
    return 'Welcome to Paracetamol, your family medicine safety and reminder guide. Fixed medical rules check active ingredients, duplicates, and allergies, and caregivers see when a dose is missed. You can try the guest demo without signing up, or sign in to save your own medicines. This is for information only and does not replace a doctor.';
  }

  // 2. Auth page
  if (pathname.startsWith('/auth')) {
    if (isHi) {
      return 'साइन इन या नया खाता बनाएँ। आप मरीज़, देखभाल करने वाले या डॉक्टर की भूमिका चुन सकते हैं। डॉक्टर के खाते एडमिन की मंज़ूरी के बाद ही सूची में दिखते हैं। आप बिना खाते के गेस्ट डेमो भी इस्तेमाल कर सकते हैं।';
    }
    if (isMr) {
      return 'साइन इन करा किंवा नवीन खाते तयार करा. तुम्ही रुग्ण, काळजीवाहक किंवा डॉक्टर अशी भूमिका निवडू शकता. डॉक्टरांची प्रोफाइल अ‍ॅडमिनच्या मंजुरीनंतरच यादीत दिसते. तुम्ही खात्याशिवाय गेस्ट डेमो देखील वापरू शकता.';
    }
    return 'Sign in or create an account on Paracetamol. You can sign up as a patient, caregiver, or doctor. New doctor accounts stay pending until an admin approves them. You can also try guest demo data without creating an account.';
  }

  // 3. Doctor workspace
  if (pathname.startsWith('/doctor')) {
    const status = input.doctorWorkspaceStatus || 'pending';
    const reqCount = input.doctorIncomingCount ?? 0;
    if (isHi) {
      return `यह आपका डॉक्टर कार्यक्षेत्र है। आपके प्रोफ़ाइल की स्थिति अभी ${status} है। आपके पास अभी ${reqCount} मरीज़ साझा अनुरोध हैं। आप केवल वही डेटा देख सकते हैं जिसे मरीज़ ने साझा किया है और जिसे आपने स्वीकार किया है।`;
    }
    if (isMr) {
      return `हे तुमचे डॉक्टर कार्यक्षेत्र आहे. तुमच्या प्रोफाइलची स्थिती सध्या ${status} आहे. तुमच्याकडे सध्या ${reqCount} रुग्ण विनंत्या आहेत. तुम्ही फक्त रुग्णांनी शेअर केलेला आणि तुम्ही स्वीकारलेला डेटा पाहू शकता.`;
    }
    return `Doctor workspace. Your doctor profile status is currently ${status}. You have ${reqCount} incoming patient sharing requests. You can manage weekly availability, review appointments, and view shared records only after accepting an active request.`;
  }

  // 4. Admin workspace
  if (pathname.startsWith('/admin')) {
    const pending = input.adminPendingCount ?? 0;
    if (isHi) {
      return `यह एडमिन समीक्षा पेज है। अभी ${pending} डॉक्टर प्रोफ़ाइल मंज़ूरी के लिए लंबित हैं। आप प्रत्येक डॉक्टर का पंजीकरण देखकर उसे मंज़ूर या अस्वीकार कर सकते हैं।`;
    }
    if (isMr) {
      return `हे अ‍ॅडमिन तपासणी पान आहे. सध्या ${pending} डॉक्टर प्रोफाइल मंजुरीसाठी प्रलंबित आहेत. तुम्ही प्रत्येक डॉक्टरांची नोंदणी तपासून मंजूर किंवा नाकारू शकता.`;
    }
    return `Admin doctor verification workspace. There are ${pending} pending doctor profiles waiting for review. Only approved doctors appear in the patient directory. Review each registration before approving or rejecting.`;
  }

  // 5. Today screen
  if (pathname === '/app/today') {
    const sentences: string[] = [];
    if (isHi) {
      sentences.push(
        `आज की दवाइयाँ, ${personName} के लिए। आज ${input.totalDosesCount} में से ${input.takenDosesCount} खुराक ली गई हैं।`,
      );
      if (input.nextDose) {
        const med = speakMed(input.nextDose.medicineName);
        const food = translateFoodNote(input.nextDose.foodInstruction, t);
        sentences.push(
          `अगली दवाई ${med} है, समय ${input.nextDose.timeLabel}, ${food}।`,
        );
      } else {
        sentences.push(`${personName} की आज की सभी तय दवाइयाँ हो गई हैं।`);
      }
    } else if (isMr) {
      sentences.push(
        `आजची औषधे, ${personName} साठी. आज ${input.totalDosesCount} पैकी ${input.takenDosesCount} डोस घेतले आहेत.`,
      );
      if (input.nextDose) {
        const med = speakMed(input.nextDose.medicineName);
        const food = translateFoodNote(input.nextDose.foodInstruction, t);
        sentences.push(
          `पुढील औषध ${med} आहे, वेळ ${input.nextDose.timeLabel}, ${food}.`,
        );
      } else {
        sentences.push(`${personName} ची आजची सर्व ठरलेली औषधे झाली आहेत.`);
      }
    } else {
      sentences.push(
        `Today's medicines for ${personName}. ${input.takenDosesCount} of ${input.totalDosesCount} scheduled doses are done today.`,
      );
      if (input.nextDose) {
        const food = translateFoodNote(input.nextDose.foodInstruction, t);
        sentences.push(
          `Next dose for ${personName} is ${input.nextDose.medicineName} at ${input.nextDose.timeLabel}, ${food}.`,
        );
      } else {
        sentences.push(`All scheduled doses for ${personName} are done for today.`);
      }
    }

    if (
      input.safetyResult &&
      (input.safetyResult.status === 'red' || input.safetyResult.status === 'yellow') &&
      urgentReason
    ) {
      const spokenMeds = urgentReason.medicines.map(speakMed);
      const localized = translateSafetyReason(
        { ...urgentReason, medicines: spokenMeds },
        input.safetyResult.backendReachable,
        t,
      );
      sentences.push(`${localized.title}. ${localized.what} ${localized.whatToDo}`);
    } else if (input.safetyResult?.status === 'grey') {
      sentences.push(t.safety.statusMessageGrey);
    }

    return sentences.join(' ');
  }

  // 6. Safety screen
  if (pathname === '/app/safety') {
    const status = input.safetyResult?.status ?? 'grey';
    const sentences: string[] = [];
    if (isHi) {
      const statusWord =
        status === 'red'
          ? 'लाल चेतावनी'
          : status === 'yellow'
            ? 'पीली सावधानी'
            : status === 'green'
              ? 'जाँची गई सूची में कोई समस्या नहीं मिली'
              : 'धूसर, अभी जाँच पूरी नहीं';
      sentences.push(`${personName} की सुरक्षा जाँच। वर्तमान स्थिति: ${statusWord}।`);
    } else if (isMr) {
      const statusWord =
        status === 'red'
          ? 'लाल इशारा'
          : status === 'yellow'
            ? 'पिवळी खबरदारी'
            : status === 'green'
              ? 'तपासलेल्या यादीत कोणतीही समस्या आढळली नाही'
              : 'राखाडी, तपासणी अपूर्ण आहे';
      sentences.push(`${personName} साठी सुरक्षा तपासणी. सध्याची स्थिती: ${statusWord}.`);
    } else {
      const statusWord =
        status === 'red'
          ? 'Red warning'
          : status === 'yellow'
            ? 'Yellow caution'
            : status === 'green'
              ? 'Green, nothing found in our checked list'
              : 'Grey, could not complete check';
      sentences.push(`Safety check for ${personName}. Current status is ${statusWord}.`);
    }

    if (urgentReason && input.safetyResult) {
      const spokenMeds = urgentReason.medicines.map(speakMed);
      const localized = translateSafetyReason(
        { ...urgentReason, medicines: spokenMeds },
        input.safetyResult.backendReachable,
        t,
      );
      sentences.push(`${localized.what} ${localized.whatToDo}`);
    } else if (input.safetyResult?.status === 'green') {
      sentences.push(translateOverallSafetyMessage(input.safetyResult, t));
    } else {
      sentences.push(
        isHi
          ? 'अज्ञात दवाइयों को कभी सुरक्षित नहीं माना जाता। अपने डॉक्टर या फार्मासिस्ट से पुष्टि करें।'
          : isMr
            ? 'अज्ञात औषधांना कधीही सुरक्षित मानले जात नाही. कृपया डॉक्टर किंवा फार्मासिस्टशी खात्री करा.'
            : 'Unknown medicines are never marked safe. Confirm any changes with your doctor or pharmacist.',
      );
    }

    return sentences.join(' ');
  }

  // 7. Find a doctor / My appointments
  if (pathname === '/app/doctors' || pathname === '/app/appointments') {
    const count = input.matchingDoctorsCount;
    if (isHi) {
      const countLine =
        typeof count === 'number'
          ? `आपके वर्तमान फ़िल्टर से ${count} स्वीकृत डॉक्टर मिलते हैं।`
          : 'स्वीकृत डॉक्टरों की सूची लोड हो रही है।';
      return `डॉक्टर खोजें और अपॉइंटमेंट पेज। ${countLine} आप शहर, विशेषज्ञता और भाषा से खोज सकते हैं। डेमो डॉक्टरों को अनुरोध या बुकिंग नहीं भेजी जा सकती।`;
    }
    if (isMr) {
      const countLine =
        typeof count === 'number'
          ? `तुमच्या सध्याच्या फिल्टरनुसार ${count} मंजूर डॉक्टर जुळतात.`
          : 'मंजूर डॉक्टरांची यादी लोड होत आहे.';
      return `डॉक्टर शोधा आणि अपॉइंटमेंट्स पान. ${countLine} तुम्ही शहर, तज्ञता आणि भाषेनुसार शोधू शकता. डेमो डॉक्टरांना विनंती किंवा बुकिंग पाठवता येत नाही.`;
    }
    const countLine =
      typeof count === 'number'
        ? `${count} approved ${count === 1 ? 'doctor matches' : 'doctors match'} your current filters.`
        : 'Loading approved doctors in the directory.';
    return `Find a doctor and appointments. ${countLine} You can filter by city, speciality, language, and online availability.`;
  }

  // 8. History page
  if (pathname === '/app/history') {
    const total = input.historyTotalLogs ?? 0;
    const rate = input.historyOnTimePercent ?? 0;
    const streak = input.historyCurrentStreak ?? 0;
    if (total === 0) {
      if (isHi) {
        return `${personName} का दवा इतिहास। अभी तक कोई खुराक रिकॉर्ड सहेजा नहीं गया है। जब आप आज की दवाइयाँ दर्ज करेंगे, तो यहाँ असली चार्ट और स्ट्रीक दिखेंगे।`;
      }
      if (isMr) {
        return `${personName} चा औषध इतिहास. अजून कोणतीही डोस नोंद जतन केलेली नाही. तुम्ही आजची औषधे नोंदवल्यानंतर येथे खरे चार्ट आणि स्ट्रीक दिसतील.`;
      }
      return `Dose history for ${personName}. There are no saved dose logs yet. Once you mark doses on Today, your real on-time rate, charts, and streak will appear here.`;
    }
    if (isHi) {
      return `${personName} का दवा इतिहास। चुनी गई अवधि में ${total} खुराक रिकॉर्ड हैं और समय पर दर ${rate} प्रतिशत है। आपकी वर्तमान लगातार स्ट्रीक ${streak} दिन की है। हर चार्ट के नीचे टेक्स्ट सारांश और डेटा तालिका भी दी गई है।`;
    }
    if (isMr) {
      return `${personName} चा औषध इतिहास. निवडलेल्या कालावधीत ${total} डोस नोंदी आहेत आणि वेळेवर दर ${rate} टक्के आहे. तुमची सध्याची सलग स्ट्रीक ${streak} दिवसांची आहे. प्रत्येक चार्टखाली मजकूर सारांश आणि डेटा तक्ता दिला आहे.`;
    }
    return `Dose history for ${personName}. There are ${total} logged doses in this view with an on-time rate of ${rate} percent. Current streak is ${streak} ${streak === 1 ? 'day' : 'days'}. Every chart includes a text summary and a data table below it.`;
  }

  // 9. Medicines page
  if (pathname === '/app/medicines') {
    const count = input.medicines.length;
    if (isHi) {
      return `${personName} की दवाइयाँ। अभी ${count} दवाइयाँ सहेजी गई हैं${spokenMedList ? `: ${spokenMedList}` : ''}। नई दवाई जोड़ने से पहले आपको उसका नाम और मुख्य घटक की पुष्टि करनी होती है।`;
    }
    if (isMr) {
      return `${personName} ची औषधे. सध्या ${count} औषधे जतन केली आहेत${spokenMedList ? `: ${spokenMedList}` : ''}. नवीन औषध जोडण्यापूर्वी तुम्हाला त्याचे नाव आणि मुख्य घटकाची खात्री करावी लागते.`;
    }
    return `Medicines for ${personName}. There are ${count} saved ${count === 1 ? 'medicine' : 'medicines'}${spokenMedList ? `, including ${spokenMedList}` : ''}. Adding a medicine shows its matched ingredient and asks you to confirm before saving.`;
  }

  // 10. Family page
  if (pathname === '/app/family') {
    if (isHi) {
      return `परिवार और देखभाल पेज। इस सूची में ${input.familyCount} सदस्य हैं। आज ${input.missedAlertsCount} छूटी हुई खुराक के अलर्ट हैं। किसी भी सदस्य के कार्ड पर टैप करके उनकी आज की दवाइयाँ खोल सकते हैं।`;
    }
    if (isMr) {
      return `कुटुंब आणि काळजीवाहक पान. या यादीत ${input.familyCount} सदस्य आहेत. आज ${input.missedAlertsCount} चुकलेल्या डोसचे अलर्ट आहेत. कोणत्याही सदस्याच्या कार्डवर टॅप करून त्यांची आजची औषधे उघडू शकता.`;
    }
    return `Family and caregivers. There are ${input.familyCount} family members listed here. Today there are ${input.missedAlertsCount} missed-dose alerts. Open any member card to view their doses for today.`;
  }

  // 11. Emergency card
  if (pathname === '/app/card') {
    const allergiesText =
      input.allergies.length > 0 ? input.allergies.join(', ') : 'none recorded';
    if (isHi) {
      return `${personName} का आपातकालीन स्वास्थ्य कार्ड। ब्लड ग्रुप ${input.bloodGroup || 'दर्ज नहीं'} है और एलर्जी: ${allergiesText}। आपातकाल में 112 या एम्बुलेंस के लिए 108 पर कॉल करें। आप इस कार्ड को प्रिंट भी कर सकते हैं।`;
    }
    if (isMr) {
      return `${personName} चे आपत्कालीन आरोग्य कार्ड. रक्तगट ${input.bloodGroup || 'नोंदवलेला नाही'} आहे आणि अ‍ॅलर्जी: ${allergiesText}. आपत्कालीन परिस्थितीत 112 किंवा अ‍ॅम्ब्युलन्ससाठी 108 वर कॉल करा. तुम्ही हे कार्ड प्रिंट करू शकता.`;
    }
    return `Emergency health card for ${personName}. Blood group is ${input.bloodGroup || 'not recorded'}, and allergies are ${allergiesText}. In an emergency, call 112 or 108 for an ambulance. You can also print this card for your wallet.`;
  }

  // 12. Health profile
  if (pathname === '/app/profile') {
    const allergiesText =
      input.allergies.length > 0 ? input.allergies.join(', ') : 'none recorded';
    const condText =
      input.conditions.length > 0 ? input.conditions.join(', ') : 'none recorded';
    if (isHi) {
      return `${personName} की स्वास्थ्य प्रोफ़ाइल। एलर्जी: ${allergiesText}। स्वास्थ्य स्थितियाँ: ${condText}। ये विवरण आपकी सुरक्षा जाँच और आपातकालीन कार्ड में उपयोग होते हैं।`;
    }
    if (isMr) {
      return `${personName} ची आरोग्य प्रोफाइल. अ‍ॅलर्जी: ${allergiesText}. आरोग्य स्थिती: ${condText}. ही माहिती तुमच्या सुरक्षा तपासणी आणि आपत्कालीन कार्डमध्ये वापरली जाते.`;
    }
    return `Health profile for ${personName}. Recorded allergies: ${allergiesText}. Recorded conditions: ${condText}. These notes are used in your safety check and emergency card.`;
  }

  // 13. Reports & PDF
  if (pathname === '/app/reports') {
    if (isHi) {
      return `${personName} की रिपोर्ट और एक्सपोर्ट पेज। पिछले 7 दिनों में समय पर दवा लेने की दर ${input.weeklyAdherencePercent} प्रतिशत रही है। आप एक पेज का डॉक्टर सारांश प्रिंट कर सकते हैं, साप्ताहिक सीएसवी डाउनलोड कर सकते हैं या कैलेंडर फ़ाइल सहेज सकते हैं।`;
    }
    if (isMr) {
      return `${personName} चे अहवाल आणि एक्सपोर्ट पान. मागील 7 दिवसांत वेळेवर औषधे घेण्याचा दर ${input.weeklyAdherencePercent} टक्के आहे. तुम्ही एक पानी डॉक्टर सारांश प्रिंट करू शकता, साप्ताहिक सीएसव्ही किंवा कॅलेंडर फाइल डाउनलोड करू शकता.`;
    }
    return `Reports and exports for ${personName}. Seven-day adherence is ${input.weeklyAdherencePercent} percent across ${input.medicines.length} medicines. You can print a one-page doctor summary, download a weekly CSV, or export your schedule to a calendar file.`;
  }

  // 14. Scan a prescription
  if (pathname === '/app/scan') {
    if (isHi) {
      return `${personName} के लिए पर्चा स्कैन करें। आप फोटो, पीडीएफ अपलोड कर सकते हैं या टेक्स्ट पेस्ट कर सकते हैं। सहेजने से पहले हर दवाई और समय की पुष्टि करना ज़रूरी है।`;
    }
    if (isMr) {
      return `${personName} साठी प्रिस्क्रिप्शन स्कॅन करा. तुम्ही फोटो, पीडीएफ अपलोड करू शकता किंवा मजकूर पेस्ट करू शकता. जतन करण्यापूर्वी प्रत्येक औषध आणि वेळेची खात्री करणे आवश्यक आहे.`;
    }
    return `Scan a prescription for ${personName}. Upload a photo or PDF, or paste prescription text. Every extracted medicine must be checked against your paper prescription before saving. Confirmed medicines are checked by fixed safety rules.`;
  }

  // 15. Refills & stock
  if (pathname === '/app/inventory') {
    if (isHi) {
      return `${personName} के लिए दवाइयों का स्टॉक और रिफ़िल पेज। यहाँ आप बची हुई गोलियों की संख्या देख सकते हैं और कम स्टॉक होने पर समय पर रिफ़िल की योजना बना सकते हैं।`;
    }
    if (isMr) {
      return `${personName} साठी औषधांचा साठा आणि रिफिल पान. येथे तुम्ही उरलेल्या गोळ्यांची संख्या पाहू शकता आणि साठा कमी झाल्यावर वेळेवर रिफिलचे नियोजन करू शकता.`;
    }
    return `Refills and stock for ${personName}. Track how many tablets or doses remain for each medicine. Low-stock items are highlighted so you can refill before running out.`;
  }

  // 16. Vitals
  if (pathname === '/app/vitals') {
    if (isHi) {
      return `${personName} के वाइटल्स लॉग पेज। यहाँ आप ब्लड प्रेशर, शुगर, वज़न और अन्य रीडिंग दर्ज कर सकते हैं। कोई भी असामान्य बदलाव होने पर अपने डॉक्टर से सलाह लें।`;
    }
    if (isMr) {
      return `${personName} चे व्हायटल्स लॉग पान. येथे तुम्ही रक्तदाब, साखर, वजन आणि इतर नोंदी ठेवू शकता. कोणताही असामान्य बदल असल्यास तुमच्या डॉक्टरांचा सल्ला घ्या.`;
    }
    return `Vitals log for ${personName}. Record blood pressure, blood sugar, weight, heart rate, or temperature readings over time. Share trends with your doctor at your next visit.`;
  }

  // 18. Insurance
  if (pathname === '/app/insurance') {
    if (isHi) {
      return 'बीमा और सरकारी स्वास्थ्य योजना पेज। आप अपनी पॉलिसी और क्लेम नोट्स सहेज सकते हैं और केवल आखिरी चार अंक रखते हैं। यहाँ आधिकारिक योजना लिंक भी दिए गए हैं।';
    }
    if (isMr) {
      return 'विमा आणि शासकीय आरोग्य योजना पान. तुम्ही तुमच्या पॉलिसी आणि क्लेम नोंदी ठेवू शकता, ज्यात फक्त शेवटचे चार अंक जतन होतात. अधिकृत योजनांचे दुवेही येथे उपलब्ध आहेत.';
    }
    return 'Insurance and schemes. Keep notes on your policies and claims using only the last four characters of policy numbers. Official public health scheme links are listed for reference.';
  }

  // 19. Learn
  if (pathname.startsWith('/app/learn')) {
    if (isHi) {
      return 'स्वास्थ्य मार्गदर्शिका पेज। यहाँ रोज़मर्रा की दवाइयों की सुरक्षा, खुराक और स्वास्थ्य देखभाल पर छोटे लेख दिए गए हैं। यह केवल सामान्य जानकारी के लिए है।';
    }
    if (isMr) {
      return 'आरोग्य मार्गदर्शिका पान. येथे दैनंदिन औषधांची सुरक्षितता, डोस आणि आरोग्याविषयी छोटे लेख दिले आहेत. ही केवळ सामान्य माहिती आहे.';
    }
    return 'Health guides. Read short plain-language guides on medicine safety, food timing, and everyday care. These guides are for general information only.';
  }

  // 20. Privacy and my data
  if (pathname === '/app/privacy') {
    if (isHi) {
      return 'गोपनीयता और मेरा डेटा पेज। यहाँ आप अपनी सहमति, डॉक्टर एक्सेस लॉग देख सकते हैं, अपना डेटा जेसन फ़ाइल में डाउनलोड कर सकते हैं या अपना सारा ऐप डेटा हटा सकते हैं।';
    }
    if (isMr) {
      return 'गोपनीयता आणि माझा डेटा पान. येथे तुम्ही तुमची संमती आणि डॉक्टर अ‍ॅक्सेस लॉग पाहू शकता, तुमचा डेटा डाउनलोड करू शकता किंवा तुमचा सर्व अ‍ॅप डेटा हटवू शकता.';
    }
    return 'Privacy and data control. Review your consent record, see which doctors viewed your shared data, export your own rows as JSON, or delete your app data including dose history.';
  }

  // 21. Reminders and offline
  if (pathname === '/app/offline') {
    if (isHi) {
      return 'रिमाइंडर और ऑफ़लाइन पेज। आप ब्राउज़र सूचनाएँ चालू कर सकते हैं, देखभाल करने वाले को संदेश भेज सकते हैं और आज का शेड्यूल ऑफ़लाइन सहेज सकते हैं।';
    }
    if (isMr) {
      return 'रिमाइंडर आणि ऑफलाइन पान. तुम्ही ब्राउझर सूचना सुरू करू शकता, काळजीवाहकाला संदेश पाठवू शकता आणि आजचे वेळापत्रक ऑफलाइन जतन करू शकता.';
    }
    return 'Reminders and offline access. Turn on browser dose reminders, open a prewritten message for your caregiver, and save an offline snapshot of today and your emergency card.';
  }

  // 22. How we tested
  if (pathname === '/app/testing') {
    if (isHi) {
      return 'हमने कैसे जाँच की पेज। यहाँ हमारे सुरक्षा इंजन के असली परीक्षण परिणाम और ऐप की स्पष्ट सीमाएँ दिखाई गई हैं। यह डेटासेट अभी छोटा और असत्यापित है और डॉक्टर की जगह नहीं लेता।';
    }
    if (isMr) {
      return 'आम्ही कशी तपासणी केली पान. येथे आमच्या सुरक्षा इंजिनचे खरे चाचणी निकाल आणि अ‍ॅपच्या स्पष्ट मर्यादा दिल्या आहेत. हा डेटा संच अजून छोटा आणि असत्यापित आहे आणि डॉक्टरांचा पर्याय नाही.';
    }
    return 'How we tested. This page shows real test results for our fixed safety rules along with clear assumptions and limitations. The dataset is small and unverified, and this app never replaces a doctor or pharmacist.';
  }

  // 23. App Home (/app) and fallback
  if (isHi) {
    return `पैरासिटामोल होम। ${personName} के लिए आज ${input.remainingDosesCount} खुराक बाकी हैं। आप खोज बॉक्स या किसी भी टाइल से आज की दवाइयाँ, सुरक्षा जाँच, पर्चा स्कैन या डॉक्टर खोज खोल सकते हैं।`;
  }
  if (isMr) {
    return `पॅरासिटामॉल होम. ${personName} साठी आज ${input.remainingDosesCount} डोस बाकी आहेत. तुम्ही शोध बॉक्स किंवा कोणत्याही टाइलवरून आजची औषधे, सुरक्षा तपासणी, स्कॅन किंवा डॉक्टर शोध उघडू शकता.`;
  }
  return `Paracetamol home. ${personName} has ${input.remainingDosesCount} ${input.remainingDosesCount === 1 ? 'dose' : 'doses'} left today across ${input.medicines.length} saved medicines. Use the search box or tiles below to open Today, Safety check, Scan a prescription, History, or Find a doctor.`;
}
