export interface PrescriptionSoftWarningRule {
  id: string;
  medicineKeywords: readonly string[];
  conditionKeywords: readonly string[];
  cautionText: {
    en: string;
    hi: string;
    mr: string;
  };
}

export interface ScannedMedicineForSoftCheck {
  label: string;
  checkName?: string;
  matchedIngredient?: string | null;
}

export interface ConfirmedConditionForSoftCheck {
  name: string;
  isCritical?: boolean;
}

export interface PrescriptionSoftWarning {
  id: string;
  ruleId: string;
  medicineLabel: string;
  conditionName: string;
  conditionIsCritical: boolean;
  cautionText: {
    en: string;
    hi: string;
    mr: string;
  };
}

/**
 * Small, reviewable soft-warning rules comparing scanned prescription medicines
 * against a patient's confirmed health conditions.
 *
 * Safety policy:
 * - Informational and non-blocking only (shown in addition to deterministic POST /check).
 * - Every message advises the user to "ask your doctor or pharmacist".
 * - Never gives dosing advice or stop-taking instructions.
 */
export const PRESCRIPTION_CONDITION_SOFT_RULES: readonly PrescriptionSoftWarningRule[] = [
  {
    id: 'nsaid-kidney',
    medicineKeywords: [
      'ibuprofen',
      'diclofenac',
      'naproxen',
      'aceclofenac',
      'ketorolac',
      'piroxicam',
      'mefenamic',
      'combiflam',
      'voveran',
      'brufen',
      'zerodol',
    ],
    conditionKeywords: ['kidney', 'ckd', 'renal', 'nephropathy', 'egfr'],
    cautionText: {
      en: 'Pain relievers in the NSAID group may affect kidney health — please ask your doctor or pharmacist if this medicine is suitable for you.',
      hi: 'NSAID समूह की दर्द निवारक दवाएँ किडनी को प्रभावित कर सकती हैं — कृपया अपने डॉक्टर या फ़ार्मासिस्ट से पूछें कि यह दवा आपके लिए उपयुक्त है या नहीं।',
      mr: 'NSAID गटातील वेदनाशामक औषधे मूत्रपिंडावर परिणाम करू शकतात — कृपया हे औषध तुमच्यासाठी योग्य आहे का हे तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'nsaid-stomach-ulcer',
    medicineKeywords: [
      'ibuprofen',
      'diclofenac',
      'naproxen',
      'aceclofenac',
      'aspirin',
      'ketorolac',
      'combiflam',
      'voveran',
      'brufen',
      'zerodol',
      'ecosprin',
    ],
    conditionKeywords: ['ulcer', 'gastritis', 'gi bleed', 'gastrointestinal bleed', 'peptic'],
    cautionText: {
      en: 'NSAIDs and aspirin can irritate the stomach lining — please ask your doctor or pharmacist before using this medicine with a stomach ulcer or gastritis history.',
      hi: 'NSAID और एस्पिरिन पेट की परत को प्रभावित कर सकते हैं — कृपया पेट के अल्सर या गैस्ट्राइटिस के इतिहास में इस दवा के बारे में अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'NSAID आणि अ‍ॅस्पिरिन पोटाच्या आवरणाला त्रास देऊ शकतात — कृपया पोटाचा अल्सर किंवा गॅस्ट्रायटिसचा इतिहास असल्यास या औषधाबद्दल तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'nsaid-hypertension-heart',
    medicineKeywords: [
      'ibuprofen',
      'diclofenac',
      'naproxen',
      'aceclofenac',
      'etoricoxib',
      'combiflam',
      'voveran',
      'brufen',
      'zerodol',
    ],
    conditionKeywords: ['hypertension', 'high blood pressure', 'heart failure', 'cardiac failure'],
    cautionText: {
      en: 'NSAID pain relievers can sometimes raise blood pressure or cause fluid retention — please ask your doctor or pharmacist whether this fits your care plan.',
      hi: 'NSAID दर्द निवारक कभी-कभी रक्तचाप बढ़ा सकते हैं — कृपया अपने डॉक्टर या फ़ार्मासिस्ट से पूछें कि यह आपकी देखभाल योजना के अनुकूल है या नहीं।',
      mr: 'NSAID वेदनाशामक कधीकधी रक्तदाब वाढवू शकतात — कृपया हे तुमच्या उपचार योजनेशी जुळते का ते तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'paracetamol-liver',
    medicineKeywords: ['paracetamol', 'acetaminophen', 'dolo', 'crocin', 'calpol', 'pacimol'],
    conditionKeywords: ['liver', 'cirrhosis', 'hepatitis', 'fatty liver', 'hepatic'],
    cautionText: {
      en: 'Paracetamol is processed by the liver — please ask your doctor or pharmacist to confirm this medicine is suitable with your liver condition.',
      hi: 'पैरासिटामोल लिवर द्वारा संसाधित होती है — कृपया अपनी लिवर स्थिति के साथ इस दवा की उपयुक्तता के बारे में अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'पॅरासिटामोल यकृताद्वारे प्रक्रिया केले जाते — कृपया तुमच्या यकृताच्या स्थितीसह हे औषध योग्य आहे का हे तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'metformin-kidney',
    medicineKeywords: ['metformin', 'glycomet', 'glucophage', 'glyciphage'],
    conditionKeywords: ['kidney', 'ckd', 'renal', 'egfr'],
    cautionText: {
      en: 'Metformin is closely monitored when kidney function is reduced — please ask your doctor or pharmacist to review this with your latest kidney reports.',
      hi: 'किडनी की कार्यक्षमता कम होने पर मेटफ़ॉर्मिन की नियमित निगरानी आवश्यक होती है — कृपया अपनी नवीनतम किडनी रिपोर्ट के साथ अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'मूत्रपिंडाची कार्यक्षमता कमी असल्यास मेटफॉर्मिनची नियमित तपासणी आवश्यक असते — कृपया तुमच्या ताज्या मूत्रपिंड अहवालासह तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'steroid-diabetes-hypertension',
    medicineKeywords: [
      'prednisolone',
      'prednisone',
      'dexamethasone',
      'methylprednisolone',
      'hydrocortisone',
      'wysolone',
      'omnacortil',
      'medrol',
    ],
    conditionKeywords: ['diabetes', 'hyperglycemia', 'hypertension', 'high blood pressure', 'ulcer'],
    cautionText: {
      en: 'Steroid medicines can affect blood sugar, blood pressure, or stomach comfort — please ask your doctor or pharmacist what monitoring is helpful for you.',
      hi: 'स्टेरॉयड दवाएँ ब्लड शुगर, रक्तचाप या पेट को प्रभावित कर सकती हैं — कृपया अपने डॉक्टर या फ़ार्मासिस्ट से पूछें कि आपके लिए कौन-सी निगरानी उपयोगी है।',
      mr: 'स्टेरॉइड औषधे रक्तातील साखर, रक्तदाब किंवा पोटावर परिणाम करू शकतात — कृपया तुमच्यासाठी कोणती तपासणी उपयुक्त आहे ते तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'statin-liver',
    medicineKeywords: ['atorvastatin', 'rosuvastatin', 'simvastatin', 'atorva', 'rosuvas', 'lipitor'],
    conditionKeywords: ['liver', 'cirrhosis', 'hepatitis', 'hepatic'],
    cautionText: {
      en: 'Statin medicines are monitored closely in people with liver conditions — please ask your doctor or pharmacist to review this with your liver reports.',
      hi: 'लिवर की स्थिति वाले लोगों में स्टैटिन दवाओं की निगरानी आवश्यक होती है — कृपया अपनी लिवर रिपोर्ट के साथ अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'यकृताचा त्रास असलेल्या व्यक्तींमध्ये स्टॅटिन औषधांची काळजीपूर्वक तपासणी केली जाते — कृपया तुमच्या यकृत अहवालासह तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'betablocker-asthma',
    medicineKeywords: ['propranolol', 'atenolol', 'metoprolol', 'carvedilol', 'inderal', 'betaloc'],
    conditionKeywords: ['asthma', 'copd', 'bronchospasm', 'wheezing'],
    cautionText: {
      en: 'Beta-blocker medicines can sometimes affect breathing in people with asthma or COPD — please ask your doctor or pharmacist to confirm this option is right for you.',
      hi: 'बीटा-ब्लॉकर दवाएँ अस्थमा या COPD वाले लोगों में सांस को प्रभावित कर सकती हैं — कृपया अपने डॉक्टर या फ़ार्मासिस्ट से पूछें कि यह विकल्प आपके लिए सही है या नहीं।',
      mr: 'बीटा-ब्लॉकर औषधे दमा किंवा COPD असलेल्या व्यक्तींमध्ये श्वसनावर परिणाम करू शकतात — कृपया हा पर्याय तुमच्यासाठी योग्य आहे का हे तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'decongestant-hypertension',
    medicineKeywords: ['phenylephrine', 'pseudoephedrine', 'oxymetazoline', 'sinarest', 'wikoryl'],
    conditionKeywords: ['hypertension', 'high blood pressure', 'heart disease', 'arrhythmia'],
    cautionText: {
      en: 'Cold and sinus decongestants can raise blood pressure or heart rate — please ask your doctor or pharmacist about this medicine with your blood pressure or heart history.',
      hi: 'सर्दी और साइनस की डीकंजेस्टेंट दवाएँ रक्तचाप या हृदय गति बढ़ा सकती हैं — कृपया अपने रक्तचाप या हृदय के इतिहास के साथ इस दवा के बारे में अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'सर्दी आणि सायनसची डीकंजेस्टंट औषधे रक्तदाब किंवा हृदयाचे ठोके वाढवू शकतात — कृपया तुमच्या रक्तदाब किंवा हृदयाच्या इतिहासासह या औषधाबद्दल तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
  {
    id: 'anticoagulant-bleeding',
    medicineKeywords: ['warfarin', 'acitrom', 'acenocoumarol', 'clopidogrel', 'rivaroxaban', 'apixaban'],
    conditionKeywords: ['bleeding', 'ulcer', 'thrombocytopenia', 'hemophilia'],
    cautionText: {
      en: 'Blood-thinning medicines require extra care when there is a history of bleeding or ulcers — please ask your doctor or pharmacist to review this prescription.',
      hi: 'रक्तस्राव या अल्सर के इतिहास में खून पतला करने वाली दवाओं में विशेष सावधानी आवश्यक होती है — कृपया इस पर्ची के बारे में अपने डॉक्टर या फ़ार्मासिस्ट से पूछें।',
      mr: 'रक्तस्राव किंवा अल्सरचा इतिहास असल्यास रक्त पातळ करणाऱ्या औषधांबाबत विशेष काळजी आवश्यक असते — कृपया या प्रिस्क्रिप्शनबद्दल तुमच्या डॉक्टर किंवा फार्मासिस्टला विचारा.',
    },
  },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesKeyword(text: string, keyword: string): boolean {
  const normalizedText = text.toLowerCase();
  const normalizedKeyword = keyword.toLowerCase().trim();
  if (!normalizedText || !normalizedKeyword) return false;
  const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegex(normalizedKeyword)}([^a-z0-9]|$)`, 'i');
  return pattern.test(normalizedText) || normalizedText.includes(normalizedKeyword);
}

/**
 * Pure matcher: compares scanned medicines against the patient's confirmed conditions.
 * Never throws, never blocks saving, deduplicates by (rule, medicine, condition).
 */
export function matchPrescriptionConditionWarnings(
  medicines: readonly ScannedMedicineForSoftCheck[],
  confirmedConditions: readonly ConfirmedConditionForSoftCheck[],
): PrescriptionSoftWarning[] {
  if (medicines.length === 0 || confirmedConditions.length === 0) return [];

  const warnings: PrescriptionSoftWarning[] = [];
  const seen = new Set<string>();

  for (const med of medicines) {
    const medDisplay = (med.checkName || med.label || '').trim();
    if (!medDisplay) continue;
    const medHaystack = [med.label, med.checkName, med.matchedIngredient]
      .filter((part): part is string => Boolean(part && part.trim()))
      .join(' ');

    for (const cond of confirmedConditions) {
      const condName = String(cond.name || '').trim();
      if (!condName) continue;

      for (const rule of PRESCRIPTION_CONDITION_SOFT_RULES) {
        const medMatched = rule.medicineKeywords.some((kw) => textMatchesKeyword(medHaystack, kw));
        if (!medMatched) continue;
        const condMatched = rule.conditionKeywords.some((kw) => textMatchesKeyword(condName, kw));
        if (!condMatched) continue;

        const dedupeKey = `${rule.id}::${medDisplay.toLowerCase()}::${condName.toLowerCase()}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        warnings.push({
          id: dedupeKey,
          ruleId: rule.id,
          medicineLabel: medDisplay,
          conditionName: condName,
          conditionIsCritical: Boolean(cond.isCritical),
          cautionText: rule.cautionText,
        });
      }
    }
  }

  return warnings;
}
