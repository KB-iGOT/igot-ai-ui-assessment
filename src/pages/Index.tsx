import { useState, useEffect } from "react";
import Header from "@/components/Header";
import AssessmentTypeSelector, { hasCourseSelection, toAssessmentTypeId } from "@/components/AssessmentTypeSelector";
import StepNavigation from "@/components/StepNavigation";
import ContentInputStep from "@/components/ContentInputStep";
import ConfigurationStep, { QuestionTypeConfig } from "@/components/ConfigurationStep";
import ResultsStep from "@/components/ResultsStep";
import { toast } from "@/hooks/use-toast";
import { ListChecks, ToggleLeft, MessageSquare, FileText , Link2 , SquareCheckBig } from "lucide-react";
import { GenerateLoaderDialog } from "@/components/common/GenerateLoaderDialog";
import Tooltip from "@mui/material/Tooltip";
import { ACCESS_TOKEN_2 } from "@/components/ConstantAPI";
import { useLocation } from "react-router-dom";
import { fetchAssessmentStatus } from "@/components/assessment-api";
import { bloomDefaultsFor, defaultLevelForAssessmentType } from "@/components/assessment-level";
import {
  SCENARIO_REQUEST_FIELDS,
  defaultScenarioLevels,
  isScenarioApiType,
  isScenarioAssessment,
  normalizeScenarioQuestion,
  scenarioDefaultQuestionTypes,
  scenarioContentReady,
  scenarioLevelsFrom,
  uiQuestionType,
} from "@/components/scenario";

const INITIAL_ASSESSMENT_TYPE = "practice";

const defaultQuestionTypes = [
  { id: "mcq", name: "Single selection MCQs", icon: ListChecks, enabled: true, count: 10 },
  { id: "ftb", name: "Fill in the blanks", icon: ToggleLeft, enabled: true, count: 5 },
  { id: "mtf", name: "Match the following", icon: Link2 , enabled: false, count: 1 },
  { id: "truefalse", name: "True/False", icon: ToggleLeft, enabled: false, count: 1 },
  { id: "multichoice", name: "Multiple selection MCQs", icon: SquareCheckBig, enabled: false, count: 1 },
  // { id: "essay", name: "Essay", icon: FileText, enabled: false, count: 0 },
];

/** Scenario assessments offer their own six question types. */
const defaultQuestionTypesFor = (assessmentType: string) =>
  isScenarioAssessment(assessmentType) ? scenarioDefaultQuestionTypes : defaultQuestionTypes;

/** A saved list field, which may arrive as an array, a JSON array string or a comma string. */
const toStringList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String).filter((v) => v.trim());
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).filter((v) => v.trim());
  } catch {
    /* not JSON — treat as a comma-separated string */
  }
  return value.split(",").map((v) => v.trim()).filter(Boolean);
};

const letterAt = (i: number) => String.fromCharCode(65 + i);

/**
 * Flattens an assessment into its authoritative question sequence.
 *
 * `question_order` is that sequence. The type buckets under `questions` are
 * storage only — `assessment_data` is a jsonb column, so their key order is
 * whatever Postgres returns, not the order the assessment is in. Reading the
 * buckets directly is how the on-screen order drifts from every download.
 *
 * Anything the order array fails to name is kept at the end rather than
 * dropped, so a stale or partial order can never hide a question.
 */
const flattenInOrder = (assessmentData: any): any[] => {
  const all = Object.values(assessmentData?.questions ?? {}).flat() as any[];
  const order = assessmentData?.question_order;
  if (!Array.isArray(order) || !order.length) return all;

  const byId = new Map(all.map((q: any) => [q?.question_id, q]));
  const named = new Set(order);
  return [
    ...order.map((id: string) => byId.get(id)).filter(Boolean),
    ...all.filter((q: any) => !named.has(q?.question_id)),
  ];
};

/**
 * `scenarioAssessment` marks every question as a scenario question (no Bloom's,
 * scenario context). Scenario question types are also recognised on their own.
 */
const normalizeQuestions = (rawQuestions: any[], scenarioAssessment = false) => {
  return rawQuestions.map((q: any, index: number) => {
    const apiType = q.question_type?.toUpperCase();
    // A scenario MCQ / multi-select is read exactly like an MCQ / multi-select.
    const type = uiQuestionType(apiType);
    // FTB answers are picked from options like an MCQ. Older FTB questions
    // carry a free-text correct_answer and no options instead.
    const isMCQ =
      type === "MCQ" ||
      (type === "FTB" && Array.isArray(q.options) && q.options.length > 0);
    const isMulti = type === "MULTICHOICE";
    const isMTF = type === "MTF";

    let options: {
      label: string;
      text: string;
      right?: string;
      index?: number;
    }[] = [];

    if ((isMCQ || isMulti) && Array.isArray(q.options)) {
      options = q.options.map((opt: any, i: number) => ({
        label: letterAt(i),
        text: opt?.text ?? "",
        // The option's own index as stored, falling back to its position only
        // when the API omits one. Kept so edits can be sent back correctly.
        index: Number.isFinite(Number(opt?.index)) ? Number(opt.index) : i,
      }));
    }

    if (isMTF && Array.isArray(q.pairs)) {
      options = q.pairs.map((pair: any, i: number) => ({
        label: letterAt(i),
        text: pair.left,
        right: pair.right,
      }));
    }

    /**
     * Display letter for an API answer index, matched against each option's
     * own `index` value rather than its array position — assessments
     * generated before prompt v4.3 carry one-based indexes, and resolving
     * those by position shows the wrong answer, off by one.
     */
    const labelForIndex = (value: any) => {
      const position = options.findIndex((o) => o.index === Number(value));
      return position >= 0 ? letterAt(position) : "";
    };

    let correctAnswer: string | string[] = "";

    if (isMCQ && q.correct_option_index !== undefined && q.correct_option_index !== null) {
      correctAnswer = labelForIndex(q.correct_option_index);
    }

    if (isMulti && Array.isArray(q.correct_option_index)) {
      correctAnswer = q.correct_option_index.map(labelForIndex).filter(Boolean);
    }

    if ((type === "FTB" && !isMCQ) || type === "TRUEFALSE") {
      correctAnswer = q.correct_answer ?? "";
    }

    const kcm = q.reasoning?.competency_alignment?.kcm || {};

    const question = {
      id: index + 1,
      questionId: q.question_id,
      type,
      bloomLevel: q.blooms_level ? q.blooms_level.charAt(0).toUpperCase() + q.blooms_level.slice(1) : "Remember",
      bloomPercent: q.relevance_percentage ?? 0,
      // MTF holds its stem in matching_context; every other type in question_text.
      question:
        (isMTF ? q.matching_context : q.question_text) ||
        (isMTF ? "Match the following" : ""),
      options,
      correctAnswer,
      question_type_rationale: q.reasoning?.question_type_rationale ?? "—",
      rationale:
        q.answer_rationale?.correct_answer_explanation ??
        q.reasoning?.question_type_rationale ??
        "—",

      // Mapping & quality. Carried on the question so edits survive — these
      // used to be re-derived per render by matching on question_text, which
      // broke whenever the text was edited.
      relevance: q.relevance_percentage ?? 0,
      learningOutcome: q.reasoning?.learning_objective_alignment ?? "",
      competency: kcm.competency_theme ?? "",
      // Not editable in the UI, but required whenever the theme is saved:
      // the API validates the KCM triple as all-or-nothing.
      competencyArea: kcm.competency_area ?? "",
      competencySubTheme: kcm.competency_sub_theme ?? "",
      courseName: q.course_name ?? "",
    };

    return scenarioAssessment || isScenarioApiType(apiType)
      ? { ...question, ...normalizeScenarioQuestion(q, type) }
      : question;
  });
};

const getConfigFromViewData = (viewJobData: any) => {
  const candidates = [
    viewJobData?.config,
    viewJobData?.metadata?.config,
    viewJobData?.metadata_config,
    viewJobData?.metadata?.metadata_config,
  ];

  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      return candidate;
    }
  }

  return {};
};

const Index = ({userDetails}) => {
  const location = useLocation();
  const [assessmentType, setAssessmentType] = useState(INITIAL_ASSESSMENT_TYPE);
  const [assessmentData, setAssessmentData] = useState<any>([]);
  const [currentStep, setCurrentStep] = useState("content");
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [courseIds, setCourseIds] = useState<any>([]);
  const [courseNames, setCourseNames] = useState<string[]>([]);
  const [topics, setTopics] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [transcriptFiles, setTranscriptFiles] = useState<File[]>([]);
  const [materialFiles, setMaterialFiles] = useState<File[]>([]);
  const [language, setLanguage] = useState('English');
  const BASE_URL = import.meta.env.VITE_API_BASE_URL;
  const [questionTypes, setQuestionTypes] = useState(defaultQuestionTypes);
  const [assessmentLevel, setAssessmentLevel] = useState(() =>
    defaultLevelForAssessmentType(INITIAL_ASSESSMENT_TYPE)
  );
  const [specificCourseId, setSpecificCourseId] = useState();
  // Optimistic-concurrency token for the editing endpoints. Sourced from
  // GET /status and advanced by every save; sending it is what turns a
  // double submission into a 409 instead of a second write.
  const [assessmentVersion, setAssessmentVersion] = useState<number | undefined>(undefined);
  const [bloomValues, setBloomValues] = useState<Record<string, number>>(() =>
    bloomDefaultsFor(defaultLevelForAssessmentType(INITIAL_ASSESSMENT_TYPE))
  );
  const [timeLimit, setTimeLimit] = useState(30);
  const [bloomEnabled, setBloomEnabled] = useState(true);

  const [competencyArea, setCompetencyArea] = useState<string | null>(null);
  const [competencyThemes, setCompetencyThemes] = useState<any[]>([]);
  const [competencySubThemes, setCompetencySubThemes] = useState<any[]>([]);
  // Scenario assessments only.
  const [scenarioTopic, setScenarioTopic] = useState("");
  const [scenarioDomains, setScenarioDomains] = useState<string[]>([]);
  const [targetAudience, setTargetAudience] = useState("");
  // Scenario picks one or more levels; the other types keep `assessmentLevel`.
  const [scenarioLevels, setScenarioLevels] = useState<string[]>(defaultScenarioLevels);
  const isScenario = isScenarioAssessment(assessmentType);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isGenerated, setIsGenerated] = useState(false);
  const [questions, setQuestions] = useState<any[]>([]);
  const [learningOutcomes, setLearningOutcomes] = useState<string[]>([]);
  useEffect(() => {
    const viewJobData = location.state?.viewJobData;
    if (!viewJobData) return;

    const assessmentDataFetch =
      typeof viewJobData.assessment_data === "string"
        ? JSON.parse(viewJobData.assessment_data)
        : viewJobData.assessment_data;

    const restoredIsScenario = isScenarioAssessment(
      getConfigFromViewData(viewJobData).assessment_type
    );
    const rawQuestions = flattenInOrder(assessmentDataFetch);
    const normalizedQuestions = normalizeQuestions(rawQuestions as any[], restoredIsScenario);

    setAssessmentData(assessmentDataFetch);
    setQuestions(normalizedQuestions);
    setSpecificCourseId(viewJobData.job_id);
    setAssessmentVersion(viewJobData.version);
    setCompletedSteps(["content", "configuration"]);
    setIsGenerated(true);
    setCurrentStep("results");

    // Restore fields needed for regenerate
    const config = getConfigFromViewData(viewJobData);

    // The job's top-level `course_id` is a job key, not always a course: a
    // course-less job stores `custom_upload_<…>` (standalone) or its own job
    // id (competency, scenario) there. Looking that up as a course 404s, so
    // those types restore no courses at all. For the rest, the real ids live
    // in the metadata/config lists, so prefer those.
    const toIdList = (value: any): string[] =>
      (typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [])
        .map((id: any) => String(id ?? "").trim())
        .filter((id: string) => id && id !== "NA" && !id.startsWith("custom_upload_"));
    const idSources: [any, any][] = [
      [viewJobData.metadata?.course_ids, viewJobData.metadata?.course_names],
      [config.course_ids, config.course_names],
      [viewJobData.course_id, viewJobData.course_names],
    ];
    const [restoredIds, restoredNames] =
      idSources
        .map(([ids, names]) => [toIdList(ids), names] as const)
        .find(([ids]) => ids.length > 0) ?? [[], undefined];

    const toNames = (value: any): string[] =>
      typeof value === "string" ? value.split(",").map((n) => n.trim()) : Array.isArray(value) ? value : [];
    if (restoredIds.length && hasCourseSelection(config.assessment_type)) {
      setCourseIds(restoredIds);
      const names = toNames(restoredNames).length
        ? toNames(restoredNames)
        : toNames(viewJobData.course_names);
      if (names.length) setCourseNames(names);
    }

    const rawTopicNames = viewJobData.topic_names ?? config.topic_names;
    if (rawTopicNames) {
      // Sent as one comma-separated field, so any saved entry may hold several topics.
      setTopics([
        ...new Set(
          toStringList(rawTopicNames)
            .flatMap((t) => t.split(","))
            .map((t) => t.trim())
            .filter(Boolean)
        ),
      ]);
    }

    if (config.assessment_type) setAssessmentType(toAssessmentTypeId(config.assessment_type));

    // Competency selections are saved as names. ContentInputStep swaps them
    // for framework terms once the framework loads; until then `name` alone
    // is enough to regenerate.
    const toNameList = (value: any): string[] => {
      const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
      return list.filter((v) => typeof v === "string" && v.trim());
    };
    if (typeof config.competency_area === "string" && config.competency_area) {
      setCompetencyArea(config.competency_area);
    }
    setCompetencyThemes(toNameList(config.competency_themes).map((name) => ({ name })));
    setCompetencySubThemes(toNameList(config.competency_sub_themes).map((name) => ({ name })));
    if (restoredIsScenario) {
      setScenarioTopic(String(config[SCENARIO_REQUEST_FIELDS.topic] ?? ""));
      setScenarioDomains(toStringList(config[SCENARIO_REQUEST_FIELDS.domains]));
      setTargetAudience(String(config[SCENARIO_REQUEST_FIELDS.audience] ?? ""));
      const levels = scenarioLevelsFrom(toStringList(config[SCENARIO_REQUEST_FIELDS.levels]));
      if (levels.length) setScenarioLevels(levels);
    }
    if (config.difficulty) setAssessmentLevel(config.difficulty);
    if (config.language) setLanguage(config.language.charAt(0).toUpperCase() + config.language.slice(1));
    const timeLimitValue = config.time_limit ?? viewJobData.time_limit;
    if (timeLimitValue) setTimeLimit(Number(timeLimitValue));

    if (typeof config.enable_blooms === "boolean") {
      setBloomEnabled(config.enable_blooms);
    }

    if (config.blooms_config) {
      const blooms = typeof config.blooms_config === "string" ? JSON.parse(config.blooms_config) : config.blooms_config;
      setBloomValues(blooms);
    }

    if (config.question_type_counts) {
      const counts = typeof config.question_type_counts === "string" ? JSON.parse(config.question_type_counts) : config.question_type_counts;
      setQuestionTypes(prev => (restoredIsScenario ? scenarioDefaultQuestionTypes : prev).map(qt => ({
        ...qt,
        enabled: qt.id in counts,
        count: counts[qt.id] ?? qt.count,
      })));
    }

    // `viewJobData` is a snapshot taken when "View" was clicked in Past
    // Assessments. The browser keeps it in history state across a hard
    // refresh, so this effect re-runs on reload with that SAME frozen
    // snapshot rather than anything newer — a page reload alone never calls
    // the status API. Re-confirm against the server so a reload always shows
    // what is actually saved, not just what was true when the snapshot was
    // taken.
    if (viewJobData.job_id) {
      fetchAssessmentStatus(viewJobData.job_id)
        .then((data) => {
          const freshAssessmentData =
            typeof data.assessment_data === "string"
              ? JSON.parse(data.assessment_data)
              : data.assessment_data;
          if (!freshAssessmentData?.questions) return;

          setAssessmentData(freshAssessmentData);
          setAssessmentVersion(data.version);
          setQuestions(normalizeQuestions(flattenInOrder(freshAssessmentData), restoredIsScenario));
        })
        .catch(() => {
          /* keep showing the snapshot already applied above */
        });
    }
  }, []);

  const handleBloomChange = (id: string, value: number) => {
    setBloomValues((prev) => ({ ...prev, [id]: value }));
  };

  /**
   * A level chosen by the user — picked on the Configuration step, or
   * defaulted from a selected course — also resets Bloom's to that level's
   * default distribution, which the user can then adjust. Re-choosing the
   * current level keeps any adjustments. Restoring a past assessment sets
   * both directly instead, so its saved distribution is kept.
   */
  const handleAssessmentLevelChange = (level: string) => {
    if (level === assessmentLevel) return;
    setAssessmentLevel(level);
    setBloomValues(bloomDefaultsFor(level));
  };

  /** Puts the level, and Bloom's with it, back to where `type` starts. */
  const resetLevelForType = (type: string) => {
    const level = defaultLevelForAssessmentType(type);
    setAssessmentLevel(level);
    setBloomValues(bloomDefaultsFor(level));
  };
  const handleContentNext = () => {
    // Key Learning Areas are optional for scenario; its own inputs are checked on the step.
    if (!isScenario && topics.length === 0) {
      toast({
        title: "Topics Required",
        description: "Please add at least one topic.",
        variant: "destructive",
      });
      return;
    }

    setCompletedSteps((prev) => [...new Set([...prev, "content"])]);
    setCurrentStep("configuration");
  };

  const pollGenerationStatus = async (
    jobId: string,
    onComplete: (data: any) => void,
    onError: (error: any) => void
  ) => {
    const poll = async () => {
      try {
        const response = await fetch(
          `/apis/proxies/v8/ai/assessments/v1/status/${jobId}`
          , {
          }
        );

        const result = await response.json();

        if (result.status === "COMPLETED") {
          onComplete(result);
          return;
        }

        if (result.status === "FAILED") {
          // onError(result); 
          toast({
            title: "Error",
            description: "Unable to generate assessment, please try again.",
            variant: "destructive",
          });
          onError(result);
          return;
        }
        setTimeout(poll, 5000);
      } catch (err) {
        onError(err);
      }
    };

    poll();
  };

  const handleGenerate = async (source: "generate" | "regenerate" = "generate") => {
    console.log('called')
    setIsGenerating(true);
    const enabledQuestionTypes = questionTypes
      .filter(q => q.enabled && q.count > 0)
      .map(q => q.id);
    const totalQuestions = questionTypes
      .filter(q => q.enabled)
      .reduce((sum, q) => sum + q.count, 0);
    const questionTypeCounts = questionTypes
      .filter(q => q.enabled && q.count > 0)
      .reduce((acc: Record<string, number>, q) => {
        acc[q.id] = q.count;
        return acc;
      }, {});
    const formData = new FormData();
    formData.append(
      "question_type_counts",
      JSON.stringify(questionTypeCounts)
    );

    const isCompetency = assessmentType.toLowerCase() === "competency";
    // Scenario assessments have no course. Their competency picks are optional,
    // but are sent like a competency assessment's whenever made, so the saved
    // job keeps them and they show pre-selected when it is opened again.
    if (!isCompetency && !isScenario) {
      formData.append("course_ids", courseIds);
      formData.append("course_names", courseNames.join(","));
    } else {
      if (competencyArea) {
        formData.append("competency_area", competencyArea);
      }
      competencyThemes.forEach((theme: any) => {
        formData.append("competency_themes", theme.name);
      });
      competencySubThemes.forEach((subTheme: any) => {
        formData.append("competency_sub_themes", subTheme.name);
      });
    }
    const force: any = (source == 'generate') ? false : true
    formData.append("force", force);

    // 🔹 From this component
    formData.append("assessment_type", assessmentType.toLowerCase());
    if (isScenario) {
      // One JSON array, e.g. ["beginner","intermediate","advanced"], like
      // question_type_counts — not one entry per level.
      formData.append(SCENARIO_REQUEST_FIELDS.levels, JSON.stringify(scenarioLevels));
    } else {
      formData.append("difficulty", assessmentLevel);
    }
    formData.append("total_questions", totalQuestions.toString());

    // enabledQuestionTypes.forEach(type => {
    //   formData.append("question_types", type);
    // });


    formData.append("time_limit", timeLimit.toString());
    // Scenario assessments have no Bloom's concept, so never send a distribution.
    if (bloomEnabled && !isScenario) {
      formData.append("blooms_config", JSON.stringify(bloomValues));
    }

    // Key Learning Areas: one plain form field, comma-separated, e.g.
    // "how to use ai, ai output" — not one entry per topic, and not JSON.
    if (topics.length) {
      formData.append("topic_names", topics.join(", "));
    }
    if (isScenario) {
      formData.append(SCENARIO_REQUEST_FIELDS.topic, scenarioTopic.trim());
      // One JSON array, e.g. ["Project delays","scope creep"] — not one entry per domain.
      formData.append(SCENARIO_REQUEST_FIELDS.domains, JSON.stringify(scenarioDomains));
      formData.append(SCENARIO_REQUEST_FIELDS.audience, targetAudience.trim());
    }
    formData.append("language", (language).toLowerCase());
    formData.append("additional_instructions", notes || "—");
    // formData.append("additional_instructions", "Auto-generated");
    // 🔹 Append transcript files
    [...transcriptFiles, ...materialFiles].forEach(file => {
      formData.append("files", file);
    });
    try {
      const response = await fetch(`/apis/proxies/v8/ai/assessments/v1/generate`, {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        let errorMessage = "Unable to generate assessment, please try again.";
        
        if (response.status === 422) {
          errorMessage = "Invalid input provided. Please check your selections and try again.";
        } else if (response.status === 500) {
          errorMessage = "Server error occurred. Please try again later.";
        }
        
        toast({
          title: "Error",
          description: errorMessage,
          variant: "destructive",
        });
        
        setIsGenerating(false);
        return;
      }


      const result = await response.json();
      setSpecificCourseId(result.job_id)
      
   



     
      pollGenerationStatus(
        
        result.job_id,
        (completedData) => {

          // FIX: Only parse if it's a string
          const assessmentDataFetch =
            typeof completedData.assessment_data === "string"
              ? JSON.parse(completedData.assessment_data)
              : completedData.assessment_data;

          if (!assessmentDataFetch?.questions) {
            setIsGenerating(false);
            return;
          }

          setAssessmentData(assessmentDataFetch);
          setAssessmentVersion(completedData.version);


          const rawQuestions = flattenInOrder(assessmentDataFetch);
          const normalizedQuestions = normalizeQuestions(rawQuestions, isScenario);
          setQuestions(normalizedQuestions);
          setCurrentStep("results");
          setIsGenerating(false);
          setIsGenerated(true);
          setCompletedSteps((prev) =>
            [...new Set([...prev, "configuration"])]
          );

          toast({
            title: "Assessment Generated!",
            description: `${normalizedQuestions.length} questions created.`,
          });
        },
        (error) => {
          console.error("Generation failed:", error);
          setIsGenerating(false);
        }
      );
     




    } catch (error) {
      console.error(error);
      toast({
        title: "Error",
        description: "An unexpected error occurred. Please try again.",
        variant: "destructive",
      });
      setIsGenerating(false);
    }
  };
  /**
   * Re-reads the assessment from the server and replaces what is on screen.
   *
   * Called after a 409 or a vanished question — both mean the local copy is
   * behind and nothing was written, so the only correct move is to reload and
   * let the reviewer re-apply. Retrying the same call would just conflict again.
   */
  const reloadAssessment = async () => {
    if (!specificCourseId) return;
    const data = await fetchAssessmentStatus(specificCourseId as string);

    const assessmentDataFetch =
      typeof data.assessment_data === "string"
        ? JSON.parse(data.assessment_data)
        : data.assessment_data;

    if (!assessmentDataFetch?.questions) return;

    setAssessmentData(assessmentDataFetch);
    setAssessmentVersion(data.version);
    setQuestions(normalizeQuestions(flattenInOrder(assessmentDataFetch), isScenario));
  };



  const handleStartOver = () => {
    setCurrentStep("content");
    setCompletedSteps([]);
    setCourseIds([]);
    setCourseNames([]);
    setTopics([]);
    setNotes("");
    setTranscriptFiles([]);
    setMaterialFiles([]);
    setLearningOutcomes([]);
    setQuestionTypes(defaultQuestionTypesFor(assessmentType));
    resetLevelForType(assessmentType);
    setTimeLimit(30);
    setIsGenerated(false);
    setCompetencyArea(null);
    setCompetencyThemes([]);
    setCompetencySubThemes([]);
    setScenarioTopic("");
    setScenarioDomains([]);
    setTargetAudience("");
    setScenarioLevels(defaultScenarioLevels());
  };

  const totalQuestions = isGenerated && questions?.length > 0
    ? questions?.length
    : questionTypes?.filter((qt) => qt.enabled)?.reduce((sum, qt) => sum + qt.count, 0);

  return (
    <div className="min-h-screen bg-background">
      <GenerateLoaderDialog open={isGenerating} />
      <main className="container mx-auto lg:px-4 md:px-2 sm:px-1 py-6 max-w-4xl">
        {/* Title */}
        <div className="mb-5">
          <h1 className="text-2xl font-semibold text-foreground">iGOT AI Assessment Generator</h1>
          <p className="text-sm text-muted-foreground">Create curriculum-aligned assessments with iGOT AI</p>
        </div>

        <div className="flex items-center mb-3">
          <h3 className="text-sm font-medium text-foreground">Assessment Type</h3>
          <Tooltip
            title="Choose the assessment type based on your evaluation needs — practice for revision, final for end-of-course, comprehensive for multi-course, standalone for independent, competency for KCM-mapped, or scenario for scenario-based assessments."
            arrow
            placement="top"
            componentsProps={{
              tooltip: {
                sx: {
                  backgroundColor: "#fff",
                  color: "#000",
                  fontSize: "14px",
                  padding: "8px 12px",
                  boxShadow: "0 3px 10px rgba(0,0,0,0.15)"
                }
              },
              arrow: {
                sx: {
                  color: "#fff"
                }
              }
            }}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" className="lucide lucide-info w-4 h-4 text-muted-foreground cursor-help ml-3" data-state="closed"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg>
          </Tooltip>
        </div>

        {/* Assessment Type Selector */}
        <div className="mb-5">
          <AssessmentTypeSelector
            selected={assessmentType}
            onSelect={(type) => {
              if (currentStep === 'results') {
                handleStartOver();
              }
              // Scenario has its own question types; swap only when moving in
              // or out of it, so the other types keep today's behaviour.
              if (isScenarioAssessment(type) !== isScenario) {
                setQuestionTypes(defaultQuestionTypesFor(type));
              }
              setAssessmentType(type);
              resetLevelForType(type);
              setLearningOutcomes([]);
              setCourseIds([]);
              setTopics([]);
              setScenarioTopic("");
              setScenarioDomains([]);
              setTargetAudience("");
              setScenarioLevels(defaultScenarioLevels());
            }}
            currentStep={currentStep}
          />
        </div>

        {/* Step Navigation */}
        <StepNavigation
          currentStep={currentStep}
          onStepChange={setCurrentStep}
          completedSteps={completedSteps}
          topics={topics}
          courseIds={courseIds}
          // Scenario has no course and optional topics: it is ready once its own inputs are.
          canProceed={
            isScenario
              ? scenarioContentReady(scenarioTopic, scenarioDomains, targetAudience)
              : undefined
          }
        />

        {/* Step Content */}
        {currentStep === "content" && (
          <ContentInputStep
            assessmentType={assessmentType}
            courseIds={courseIds}
            courseNames={courseNames}
            topics={topics}
            notes={notes}
            transcriptFiles={transcriptFiles}
            materialFiles={materialFiles}
            onCourseIdsChange={setCourseIds}
            onCourseNamesChange={setCourseNames}
            onAssessmentLevelChange={handleAssessmentLevelChange}
            onTopicsChange={setTopics}
            onNotesChange={setNotes}
            onTranscriptFilesChange={setTranscriptFiles}
            onMaterialFilesChange={setMaterialFiles}
            onNext={handleContentNext}
            language={language}
            setLanguage={setLanguage}
            userDetails={userDetails}
            setLearningOutcomes={setLearningOutcomes}
            learningOutcomes={learningOutcomes}
            selectedCompetency={competencyArea}
            onCompetencyChange={setCompetencyArea}
            selectedThemes={competencyThemes}
            onThemesChange={setCompetencyThemes}
            selectedSubThemes={competencySubThemes}
            onSubThemesChange={setCompetencySubThemes}
            scenarioTopic={scenarioTopic}
            onScenarioTopicChange={setScenarioTopic}
            scenarioDomains={scenarioDomains}
            onScenarioDomainsChange={setScenarioDomains}
            targetAudience={targetAudience}
            onTargetAudienceChange={setTargetAudience}
          />
        )}

        {currentStep === "configuration" && (
          <ConfigurationStep
            questionTypes={questionTypes}
            assessmentLevel={assessmentLevel}
            bloomValues={bloomValues}
            bloomEnabled={bloomEnabled}
            timeLimit={timeLimit}
            onQuestionTypesChange={setQuestionTypes}
            onAssessmentLevelChange={handleAssessmentLevelChange}
            onBloomChange={handleBloomChange}
            onBloomToggle={setBloomEnabled}
            onTimeLimitChange={setTimeLimit}
            onBack={() => setCurrentStep("content")}
            onGenerate={() => handleGenerate("generate")}
            isGenerating={isGenerating}
            bloomsApplicable={!isScenario}
            selectedLevels={isScenario ? scenarioLevels : undefined}
            onSelectedLevelsChange={setScenarioLevels}
          />
        )}

        {currentStep === "results" && (
          <ResultsStep
            isGenerated={isGenerated}
            totalQuestions={totalQuestions}
            // Scenario: the summary lists every selected level.
            assessmentLevel={isScenario ? scenarioLevels.join(", ") : assessmentLevel}
            timeLimit={timeLimit}
            // Scenario: Key Learning Areas are optional, so show the domains too.
            topics={isScenario ? [...new Set([...scenarioDomains, ...topics])] : topics}
            onStartOver={handleStartOver}
            courseIds={courseIds}
            specificCourseId={specificCourseId}
            questions={questions}
            setQuestions={setQuestions}
            isGenerating={isGenerating}
            onRegenerate={() => handleGenerate("regenerate")}
            assessmentData={assessmentData}
            viewJobData={location.state?.viewJobData}
            jobId={specificCourseId as string | undefined}
            version={assessmentVersion}
            onVersionChange={setAssessmentVersion}
            onReload={reloadAssessment}
            isScenario={isScenario}
          />
        )}
      </main>
    </div>
  );
};

export default Index;
