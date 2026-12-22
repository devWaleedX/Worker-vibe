import type {
  FullApplicantProfile,
  OpportunityRecord,
  RecommendationMatch
} from '../shared/types.ts';

export interface MatchingWeights {
  skillsWeight: number;      // 35
  educationWeight: number;   // 25
  experienceWeight: number;  // 15
  locationWeight: number;    // 15
  preferenceWeight: number;  // 10
}

export const DEFAULT_MATCHING_WEIGHTS: MatchingWeights = {
  skillsWeight: 35,
  educationWeight: 25,
  experienceWeight: 15,
  locationWeight: 15,
  preferenceWeight: 10
};

const DEGREE_RANK: Record<string, number> = {
  ANY: 0,
  HIGH_SCHOOL: 1,
  BACHELORS: 2,
  MASTERS: 3,
  PHD: 4
};

export function evaluateOpportunityMatch(
  profile: FullApplicantProfile,
  opportunity: OpportunityRecord,
  weights: MatchingWeights = DEFAULT_MATCHING_WEIGHTS
): RecommendationMatch {
  const exclusionReasons: string[] = [];
  const matchReasons: string[] = [];
  const missingRequirements: string[] = [];
  const eligibilityWarnings: string[] = [];
  const nextSteps: string[] = [];

  // 1. Mandatory Exclusion Rules (Hard Eligibility Gates)
  const isExpired = new Date(opportunity.deadline).getTime() < Date.now() || opportunity.status === 'EXPIRED';
  if (isExpired) {
    exclusionReasons.push('Application deadline has passed.');
  }

  const reqDegreeRank = DEGREE_RANK[opportunity.requiredDegree] ?? 0;
  const userDegreeRank = profile.highestDegree ? (DEGREE_RANK[profile.highestDegree] ?? 0) : 0;
  if (reqDegreeRank > userDegreeRank) {
    exclusionReasons.push(
      profile.highestDegree
        ? `Requires ${opportunity.requiredDegree} qualification (your profile lists ${profile.highestDegree}).`
        : `Requires ${opportunity.requiredDegree} qualification (add your highest degree to verify eligibility).`
    );
  }

  if (opportunity.minimumGpa !== null && profile.gpa !== null && profile.gpa < opportunity.minimumGpa) {
    exclusionReasons.push(
      `Minimum GPA requirement is ${opportunity.minimumGpa.toFixed(1)} / 4.0 (your GPA is ${profile.gpa.toFixed(2)}).`
    );
  } else if (opportunity.minimumGpa !== null && profile.gpa === null) {
    eligibilityWarnings.push(
      `Minimum GPA of ${opportunity.minimumGpa.toFixed(1)} required — add your GPA to verify eligibility.`
    );
  }

  if (opportunity.eligibleNationalities !== 'ALL') {
    if (!profile.nationality) {
      eligibilityWarnings.push(
        `Restricted nationality eligibility (${opportunity.eligibleNationalities}) — add your nationality to verify eligibility.`
      );
    } else if (
      !opportunity.eligibleNationalities
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
        .some(
          (allowed) =>
            allowed === 'all' ||
            allowed === profile.nationality!.toLowerCase() ||
            allowed.includes('international')
        )
    ) {
      exclusionReasons.push(
        `Restricted nationality eligibility (${opportunity.eligibleNationalities}).`
      );
    }
  }

  const userSkillSet = new Set(profile.skills.map((s) => s.name.toLowerCase().trim()));
  const missingMandatorySkills = opportunity.mandatorySkills.filter(
    (ms) => !userSkillSet.has(ms.toLowerCase().trim())
  );

  if (missingMandatorySkills.length > 0) {
    exclusionReasons.push(
      `Mandatory skill requirement missing: ${missingMandatorySkills.join(', ')}.`
    );
    missingRequirements.push(...missingMandatorySkills.map((s) => `Mandatory skill: ${s}`));
  }

  // 2. Weighted Scoring Calculation (0 - 100)
  // A. Skills Alignment (up to 35 pts)
  const oppSkills = opportunity.skills.length > 0 ? opportunity.skills : [];
  const matchingSkills = oppSkills.filter((s) => userSkillSet.has(s.toLowerCase().trim()));
  const nonMatchingSkills = oppSkills.filter((s) => !userSkillSet.has(s.toLowerCase().trim()));

  let skillsScore = weights.skillsWeight * 0.65;
  if (oppSkills.length > 0) {
    const ratio = matchingSkills.length / oppSkills.length;
    skillsScore = Math.round(weights.skillsWeight * Math.min(1, ratio + 0.15));
    if (matchingSkills.length > 0) {
      matchReasons.push(`Matches ${matchingSkills.length} of ${oppSkills.length} target skills`);
    }
    if (nonMatchingSkills.length > 0) {
      missingRequirements.push(...nonMatchingSkills.slice(0, 3));
    }
  }

  // B. Education & Field Alignment (up to 25 pts)
  let educationScore = 0;
  if (userDegreeRank >= reqDegreeRank) {
    educationScore += weights.educationWeight * 0.6;
    matchReasons.push(`Meets ${opportunity.requiredDegree === 'ANY' ? 'open' : opportunity.requiredDegree} academic threshold`);
  }
  const oppField = opportunity.fieldOfStudy.toLowerCase();
  const userField = (profile.fieldOfStudy || '').toLowerCase();
  if (
    oppField === 'all' ||
    (userField && (oppField.includes(userField) || userField.includes(oppField) || oppField.includes('stem') || oppField.includes('computer')))
  ) {
    educationScore += weights.educationWeight * 0.4;
    if (oppField !== 'all' && userField) {
      matchReasons.push(`Aligned with your ${profile.fieldOfStudy} academic background`);
    }
  }

  // C. Experience Level (up to 15 pts)
  let experienceScore = 0;
  if (profile.yearsOfExperience === null) {
    experienceScore = 0;
    if (opportunity.minExperienceYears > 0) {
      eligibilityWarnings.push(
        `Prefers ${opportunity.minExperienceYears}+ years of experience — add your experience to verify eligibility.`
      );
    }
  } else if (profile.yearsOfExperience >= opportunity.minExperienceYears) {
    experienceScore = weights.experienceWeight;
    if (opportunity.minExperienceYears > 0) {
      matchReasons.push(`${profile.yearsOfExperience}+ yrs experience satisfies ${opportunity.minExperienceYears}+ yr requirement`);
    }
  } else {
    const gap = opportunity.minExperienceYears - profile.yearsOfExperience;
    experienceScore = Math.max(0, weights.experienceWeight - gap * 5);
    eligibilityWarnings.push(
      `Prefers ${opportunity.minExperienceYears}+ years of experience (profile shows ${profile.yearsOfExperience} yr).`
    );
  }

  // D. Country & Work Mode Alignment (up to 15 pts)
  let locationScore = 0;
  const prefCountries = profile.preferences.preferredCountries.map((c) => c.toLowerCase());
  if (
    prefCountries.includes(opportunity.country.toLowerCase()) ||
    opportunity.country.toLowerCase() === 'global' ||
    opportunity.workMode === 'REMOTE'
  ) {
    locationScore = weights.locationWeight;
    matchReasons.push(
      opportunity.workMode === 'REMOTE'
        ? 'Matches global remote accessibility'
        : `Located in preferred destination (${opportunity.country})`
    );
  } else if (profile.preferences.remoteOnly) {
    locationScore = 3;
    eligibilityWarnings.push('On-site relocation required (your preference is set to Remote).');
  } else {
    locationScore = Math.round(weights.locationWeight * 0.55);
  }

  // E. Opportunity Type & Funding Preference (up to 10 pts)
  let preferenceScore = 0;
  if (
    profile.preferences.preferredTypes.length === 0 ||
    profile.preferences.preferredTypes.includes(opportunity.type)
  ) {
    preferenceScore += weights.preferenceWeight * 0.6;
  }
  if (
    profile.preferences.fundingRequirement === 'ANY' ||
    profile.preferences.fundingRequirement === opportunity.fundingType ||
    (profile.preferences.fundingRequirement === 'FULLY_FUNDED' &&
      ['FULLY_FUNDED', 'PAID_SALARY', 'FREE_ACCESS'].includes(opportunity.fundingType))
  ) {
    preferenceScore += weights.preferenceWeight * 0.4;
  }

  const eligible = exclusionReasons.length === 0;
  const rawScore = Math.round(
    skillsScore + educationScore + experienceScore + locationScore + preferenceScore
  );
  const score = eligible ? Math.max(15, Math.min(99, rawScore)) : 0;

  // Recommended Next Steps
  if (!eligible) {
    nextSteps.push('Review mandatory eligibility exclusions before preparing documents.');
  } else {
    if (nonMatchingSkills.length > 0) {
      nextSteps.push(`Highlight transferable project work covering ${nonMatchingSkills[0]}.`);
    }
    if (opportunity.requiredDocuments.length > 0) {
      nextSteps.push(`Prepare required dossier: ${opportunity.requiredDocuments.slice(0, 2).join(' & ')}.`);
    }
    nextSteps.push(
      opportunity.applicationMethod === 'INTERNAL'
        ? 'Select a tailored CV version and submit directly through Global Opportunity Hub.'
        : 'Verify official portal requirements and submit ahead of the deadline.'
    );
  }

  let bucket: RecommendationMatch['bucket'] = 'BEST_MATCH';
  if (score >= 82) {
    bucket = 'BEST_MATCH';
  } else if (opportunity.type.includes('SCHOLARSHIP') || opportunity.type === 'FELLOWSHIP') {
    bucket = 'EDUCATION';
  } else if (matchingSkills.length >= 2) {
    bucket = 'SKILLS';
  } else {
    bucket = 'INTERNATIONAL';
  }

  return {
    opportunity,
    score,
    eligible,
    exclusionReasons,
    matchReasons: matchReasons.slice(0, 4),
    matchingSkills,
    missingRequirements: Array.from(new Set(missingRequirements)).slice(0, 4),
    eligibilityWarnings,
    nextSteps,
    bucket
  };
}
