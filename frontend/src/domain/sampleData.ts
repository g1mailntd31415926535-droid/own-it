// Demo dataset for exploring the app. Every record is tagged dataset: "sample" so it can be removed without touching
// real data, excluded from real statistics, and clearly labelled. Sample assessments are hand-written examples —
// NOT outputs of an AI model — and are marked provider "sample".
import { db, type AppDB, type ConceptStatus, type EvaluationReport } from "../db/db";
import { normKey } from "./concepts";

const DAY = 86_400_000;
const P = "sample-";

type SegDef = [number, string, string]; // start s, text, translation

const SESSIONS: { id: string; title: string; lang: "en" | "vi"; daysAgo: number; segs: SegDef[] }[] = [
  {
    id: `${P}s-llm`, title: "Sample · Building LLM apps that don't hallucinate", lang: "en", daysAgo: 21,
    segs: [
      [4, "Today we look at why large language models sometimes invent facts, and what we can do about it.", "Hôm nay chúng ta xem vì sao các mô hình ngôn ngữ lớn đôi khi bịa ra thông tin, và chúng ta có thể làm gì."],
      [15, "Under the hood, every modern model uses the transformer architecture with self-attention.", "Bên trong, mọi mô hình hiện đại đều dùng kiến trúc transformer với cơ chế self-attention."],
      [27, "Self-attention lets each token weigh every other token in the context when building its representation.", "Self-attention cho phép mỗi token cân nhắc mọi token khác trong ngữ cảnh khi tạo biểu diễn của nó."],
      [41, "Text is turned into vector embeddings, so similar meanings end up close together in that space.", "Văn bản được chuyển thành vector embedding, nên các ý nghĩa giống nhau nằm gần nhau trong không gian đó."],
      [55, "Retrieval-augmented generation, or RAG, first searches a document store with those embeddings.", "Retrieval-augmented generation, hay RAG, trước tiên tìm kiếm kho tài liệu bằng các embedding đó."],
      [68, "Then the retrieved passages are placed in the prompt, so the model answers from real sources.", "Sau đó các đoạn tìm được được đưa vào prompt, để mô hình trả lời dựa trên nguồn thật."],
      [82, "RAG reduces hallucination, but it cannot fix a bad retriever: garbage in, garbage out.", "RAG giảm ảo giác, nhưng không thể sửa một bộ truy xuất kém: đầu vào tệ thì đầu ra tệ."],
      [96, "Training itself is gradient descent: we nudge the weights against the gradient of the loss.", "Bản thân việc huấn luyện là gradient descent: ta điều chỉnh trọng số ngược chiều gradient của hàm mất mát."],
    ],
  },
  {
    id: `${P}s-ml-vi`, title: "Sample · Bài giảng nhập môn học máy", lang: "vi", daysAgo: 9,
    segs: [
      [3, "Chào các bạn, hôm nay chúng ta nói về overfitting và cách đánh giá mô hình.", "Hello everyone, today we talk about overfitting and how to evaluate models."],
      [14, "Overfitting xảy ra khi mô hình học thuộc cả nhiễu trong dữ liệu huấn luyện.", "Overfitting happens when the model memorises even the noise in the training data."],
      [26, "Vì vậy độ chính xác trên tập huấn luyện rất cao nhưng trên dữ liệu mới lại giảm.", "So accuracy on the training set is very high but drops on new data."],
      [39, "Một cách khác để học là reinforcement learning, nơi tác tử học từ phần thưởng.", "Another way to learn is reinforcement learning, where an agent learns from rewards."],
      [52, "Ở mức phần cứng, mọi phép tính cuối cùng đều chạy trên các logic gate.", "At the hardware level, every computation ultimately runs on logic gates."],
      [64, "Còn quantum computing dùng qubit, có thể ở trạng thái chồng chập.", "Quantum computing uses qubits, which can be in superposition."],
      [77, "Mẹo học tập: retrieval practice, tức là tự nhớ lại kiến thức, hiệu quả hơn đọc lại.", "Study tip: retrieval practice, recalling knowledge yourself, works better than rereading."],
      [90, "Và hãy luôn dùng critical thinking khi đọc kết quả của các mô hình AI.", "And always apply critical thinking when reading the outputs of AI models."],
    ],
  },
  {
    id: `${P}s-seminar`, title: "Sample · Seminar: thinking clearly about evidence, cost and security", lang: "en", daysAgo: 4,
    segs: [
      [5, "Bayesian inference updates a prior belief with new evidence to get a posterior.", "Suy luận Bayes cập nhật niềm tin tiên nghiệm bằng bằng chứng mới để có hậu nghiệm."],
      [19, "Cognitive load theory says working memory is tiny, so badly designed lessons overload it.", "Lý thuyết tải nhận thức nói rằng trí nhớ làm việc rất nhỏ, nên bài học thiết kế kém sẽ làm nó quá tải."],
      [33, "Every choice has an opportunity cost: the value of the best alternative you gave up.", "Mọi lựa chọn đều có chi phí cơ hội: giá trị của phương án tốt nhất mà bạn đã bỏ qua."],
      [47, "Cryptographic hash functions map any input to a fixed-size digest that is infeasible to invert.", "Hàm băm mật mã ánh xạ mọi đầu vào thành một giá trị băm có kích thước cố định, gần như không thể đảo ngược."],
      [61, "Computational complexity tells us how running time grows as the input grows.", "Độ phức tạp tính toán cho biết thời gian chạy tăng thế nào khi đầu vào tăng."],
      [75, "Quantum entanglement links particles so that measuring one constrains the other.", "Rối lượng tử liên kết các hạt sao cho việc đo một hạt ràng buộc hạt kia."],
    ],
  },
];

const CONCEPTS: { key: string; keyword: string; category: string; description: string; status: ConceptStatus; daysAgo: number; practicedDaysAgo?: number; src?: [string, number] }[] = [
  { key: "rag", keyword: "Retrieval-Augmented Generation", category: "AI systems", description: "Grounding an LLM's answer in documents retrieved at query time.", status: "mastered", daysAgo: 21, practicedDaysAgo: 2, src: [`${P}s-llm`, 4] },
  { key: "transformer", keyword: "Transformer Architecture", category: "Deep learning", description: "Neural network architecture built on self-attention instead of recurrence.", status: "needs_review", daysAgo: 21, practicedDaysAgo: 5, src: [`${P}s-llm`, 1] },
  { key: "overfit", keyword: "Overfitting", category: "Machine learning", description: "A model fits noise in the training data and generalises poorly.", status: "new", daysAgo: 9, src: [`${P}s-ml-vi`, 1] },
  { key: "gd", keyword: "Gradient Descent", category: "Optimization", description: "Iteratively moving parameters against the gradient of the loss.", status: "mastered", daysAgo: 21, practicedDaysAgo: 4, src: [`${P}s-llm`, 7] },
  { key: "emb", keyword: "Vector Embeddings", category: "AI systems", description: "Dense vectors whose geometry encodes semantic similarity.", status: "in_progress", daysAgo: 21, practicedDaysAgo: 12, src: [`${P}s-llm`, 3] },
  { key: "rl", keyword: "Reinforcement Learning", category: "Machine learning", description: "Learning a policy from rewards through interaction.", status: "needs_review", daysAgo: 9, practicedDaysAgo: 3, src: [`${P}s-ml-vi`, 3] },
  { key: "qc", keyword: "Quantum Computing", category: "Computing", description: "Computation with qubits using superposition and entanglement.", status: "new", daysAgo: 9, src: [`${P}s-ml-vi`, 5] },
  { key: "gates", keyword: "Logic Gates", category: "Computing", description: "Basic Boolean operations (AND, OR, NOT…) implemented in hardware.", status: "mastered", daysAgo: 40, practicedDaysAgo: 24, src: [`${P}s-ml-vi`, 4] },
  { key: "ct", keyword: "Critical Thinking", category: "Learning", description: "Evaluating claims, evidence and reasoning before accepting them.", status: "new", daysAgo: 9, src: [`${P}s-ml-vi`, 7] },
  { key: "bayes", keyword: "Bayesian Inference", category: "Statistics", description: "Updating beliefs: posterior ∝ likelihood × prior.", status: "needs_review", daysAgo: 4, practicedDaysAgo: 1, src: [`${P}s-seminar`, 0] },
  { key: "clt", keyword: "Cognitive Load Theory", category: "Learning science", description: "Instruction should respect the limits of working memory.", status: "mastered", daysAgo: 4, practicedDaysAgo: 2, src: [`${P}s-seminar`, 1] },
  { key: "oc", keyword: "Opportunity Cost", category: "Economics", description: "The value of the best alternative given up by a choice.", status: "needs_review", daysAgo: 4, practicedDaysAgo: 1, src: [`${P}s-seminar`, 2] },
  { key: "hash", keyword: "Cryptographic Hash Functions", category: "Security", description: "One-way, collision-resistant functions producing fixed-size digests.", status: "mastered", daysAgo: 4, practicedDaysAgo: 1, src: [`${P}s-seminar`, 3] },
  { key: "cc", keyword: "Computational Complexity", category: "Computer science", description: "How resource use (time, memory) scales with input size.", status: "new", daysAgo: 4, src: [`${P}s-seminar`, 4] },
  { key: "qe", keyword: "Quantum Entanglement", category: "Physics", description: "Correlated quantum states that cannot be described independently.", status: "new", daysAgo: 4, src: [`${P}s-seminar`, 5] },
  { key: "rp", keyword: "Retrieval Practice", category: "Learning", description: "Strengthening memory by actively recalling information.", status: "needs_review", daysAgo: 9, practicedDaysAgo: 6, src: [`${P}s-ml-vi`, 6] },
];

const crit = (score: number | null, evidence: string[], comment: string) =>
  ({ score, status: score == null ? "not_assessed" : "assessed", evidence, comment }) as EvaluationReport["criteria"]["accuracy"];

function report(o: {
  acc: number | null; und: number | null; app: number | null; ct: number | null; ev: [string[], string[], string[], string[]];
  level: number; demonstrated: string[]; issues?: EvaluationReport["issues"]; gaps?: string[]; next?: string[]; actions?: string[];
}): EvaluationReport {
  const w = { accuracy: 0.35, understanding: 0.3, application: 0.2, critical_thinking: 0.15 };
  const scores = { accuracy: o.acc, understanding: o.und, application: o.app, critical_thinking: o.ct };
  const complete = Object.values(scores).every((s) => s != null);
  const overall = complete ? Math.round(Object.entries(scores).reduce((t, [k, s]) => t + w[k as keyof typeof w] * (s as number), 0)) : null;
  return {
    criteria: {
      accuracy: crit(o.acc, o.ev[0], "Sample comment on factual accuracy."),
      understanding: crit(o.und, o.ev[1], "Sample comment on mechanisms and causal links."),
      application: crit(o.app, o.ev[2], "Sample comment on real-world use."),
      critical_thinking: crit(o.ct, o.ev[3], "Sample comment on limits and trade-offs."),
    },
    overall, partial: null, weights: w, complete, rubric_version: "rubric-v1", highest_level_demonstrated: o.level,
    demonstrated_understanding: o.demonstrated, issues: o.issues ?? [], knowledge_gaps: o.gaps ?? [], corrected_explanations: [],
    next_topics: o.next ?? [], improvement_actions: o.actions ?? [],
    speaking: { structure: "Sample: clear opening, examples came late.", clarity: "Sample: mostly clear.", fluency: "Sample: a few pauses; not part of the knowledge score.", note: "Sample data." },
    unmatched_evidence_removed: 0,
  };
}

const ATTEMPTS: { concept: string; daysAgo: number; presentation: string; qa: [string, string][]; rep: EvaluationReport; to: ConceptStatus }[] = [
  {
    concept: "rag", daysAgo: 14, to: "needs_review",
    presentation: "RAG means the model retrieves documents and then answers. It removes hallucination completely because the answer comes from the documents.",
    qa: [["What happens if the retriever returns an irrelevant passage?", "Then the model still uses it and might answer wrongly."], ["How would you measure whether retrieval is good?", "Maybe check if the answer is correct."]],
    rep: report({ acc: 60, und: 66, app: 62, ct: 55, ev: [["It removes hallucination completely"], ["the model retrieves documents and then answers"], ["the model still uses it and might answer wrongly"], ["Maybe check if the answer is correct"]], level: 2,
      demonstrated: ["Knows that RAG adds retrieved documents to the prompt."],
      issues: [{ type: "incorrect", quote: "It removes hallucination completely", explanation: "RAG reduces but does not eliminate hallucination; the model can still misread or ignore sources.", correction: "RAG lowers hallucination by grounding answers, but retrieval errors and unfaithful generation remain.", serious: true }],
      gaps: ["Retrieval evaluation (recall@k, relevance)"], next: ["Retrieval evaluation metrics"], actions: ["Explain one failure mode of RAG with an example."] }),
  },
  {
    concept: "rag", daysAgo: 2, to: "mastered",
    presentation: "RAG retrieves passages with embeddings and puts them in the prompt so the model answers from sources. It reduces hallucination but a weak retriever still leads to wrong answers, so you evaluate retrieval separately with recall at k.",
    qa: [["Why can a correct passage still produce a wrong answer?", "Because the model can ignore or misread the context, so you also check faithfulness of the answer to the sources."], ["When would you not use RAG?", "When the knowledge is small and stable, fine-tuning or a plain prompt can be cheaper and faster."]],
    rep: report({ acc: 88, und: 86, app: 84, ct: 82, ev: [["It reduces hallucination but a weak retriever still leads to wrong answers"], ["retrieves passages with embeddings and puts them in the prompt"], ["you evaluate retrieval separately with recall at k"], ["the model can ignore or misread the context"]], level: 4,
      demonstrated: ["Explains the retrieve-then-generate pipeline.", "Separates retrieval quality from answer faithfulness.", "Knows when RAG is not worth it."],
      next: ["Hybrid search (BM25 + vectors)"], actions: ["Try explaining re-ranking next time."] }),
  },
  {
    concept: "transformer", daysAgo: 12, to: "needs_review",
    presentation: "Transformers read the sentence word by word like an RNN and use attention to remember earlier words.",
    qa: [["How does self-attention differ from recurrence?", "Attention looks at the previous word more strongly."]],
    rep: report({ acc: 45, und: 50, app: 55, ct: 40, ev: [["read the sentence word by word like an RNN"], ["use attention to remember earlier words"], ["Attention looks at the previous word"], ["Attention looks at the previous word more strongly"]], level: 1,
      demonstrated: ["Knows attention is central to transformers."],
      issues: [{ type: "incorrect", quote: "read the sentence word by word like an RNN", explanation: "Transformers process all positions in parallel; there is no recurrence.", correction: "Self-attention relates every token to every other token at once, which enables parallel training.", serious: true }],
      gaps: ["Positional encoding", "Parallelism vs. recurrence"], next: ["Positional encoding"], actions: ["Draw the attention matrix for a 4-token sentence."] }),
  },
  {
    concept: "transformer", daysAgo: 5, to: "needs_review",
    presentation: "A transformer processes all tokens in parallel. Self-attention computes how much each token should look at every other token, and positional encodings add order information.",
    qa: [["Why is attention cost a problem for long documents?", "Because it compares every token with every other token, so the cost grows quadratically."], ["Give one way to reduce that cost.", "I am not sure, maybe use a smaller model."]],
    rep: report({ acc: 78, und: 76, app: 60, ct: 68, ev: [["A transformer processes all tokens in parallel"], ["positional encodings add order information"], ["the cost grows quadratically"], ["the cost grows quadratically"]], level: 3,
      demonstrated: ["Parallel processing and positional encoding explained correctly.", "Knows attention is quadratic in sequence length."],
      gaps: ["Efficient attention variants (sliding window, sparse attention)"], next: ["Sparse and sliding-window attention"], actions: ["Name one efficient-attention method and its trade-off."] }),
  },
  {
    concept: "gd", daysAgo: 4, to: "mastered",
    presentation: "Gradient descent moves the weights a small step against the gradient of the loss. The learning rate sets the step size; too large diverges, too small is slow. Stochastic variants use mini-batches.",
    qa: [["Why use mini-batches instead of the full dataset?", "They are cheaper per step and the noise can help escape sharp minima."], ["What can go wrong with a fixed learning rate?", "It can oscillate near the minimum, so people use schedules or Adam."]],
    rep: report({ acc: 90, und: 87, app: 82, ct: 80, ev: [["moves the weights a small step against the gradient of the loss"], ["too large diverges, too small is slow"], ["Stochastic variants use mini-batches"], ["It can oscillate near the minimum"]], level: 4,
      demonstrated: ["Direction of the update stated correctly.", "Learning-rate trade-off explained."], next: ["Adam optimizer"] }),
  },
  {
    concept: "rl", daysAgo: 3, to: "needs_review",
    presentation: "In reinforcement learning an agent learns from rewards. It always needs labelled examples of the correct action.",
    qa: [["How does the agent know which action caused a reward that arrives later?", "It remembers the last action only."]],
    rep: report({ acc: 52, und: 58, app: null, ct: 50, ev: [["It always needs labelled examples of the correct action"], ["an agent learns from rewards"], [], ["It remembers the last action only"]], level: 2,
      demonstrated: ["Knows that rewards drive learning."],
      issues: [{ type: "incorrect", quote: "It always needs labelled examples of the correct action", explanation: "RL learns from reward signals, not labelled correct actions (that is supervised learning).", correction: "The agent explores and is told only how good the outcome was.", serious: true },
        { type: "not_discussed", quote: "", explanation: "No real-world application was described.", correction: "", serious: false }],
      gaps: ["Credit assignment", "Exploration vs. exploitation"], next: ["Temporal-difference learning"] }),
  },
  {
    concept: "gates", daysAgo: 24, to: "mastered",
    presentation: "Logic gates implement Boolean functions. NAND is universal, so any circuit can be built from NAND gates alone; adders combine XOR and AND gates.",
    qa: [["Why does NAND universality matter in practice?", "Manufacturing can rely on one well-optimised gate type to build everything."]],
    rep: report({ acc: 92, und: 85, app: 84, ct: 78, ev: [["NAND is universal"], ["adders combine XOR and AND gates"], ["one well-optimised gate type to build everything"], ["one well-optimised gate type"]], level: 4,
      demonstrated: ["Correct description of universal gates and adders."] }),
  },
  {
    concept: "rp", daysAgo: 6, to: "needs_review",
    presentation: "Retrieval practice means testing yourself instead of rereading. It works because recalling strengthens memory.",
    qa: [["Why might rereading feel more effective even though it is not?", "Because it feels familiar."]],
    rep: report({ acc: 82, und: 70, app: 58, ct: 66, ev: [["testing yourself instead of rereading"], ["recalling strengthens memory"], ["testing yourself"], ["Because it feels familiar"]], level: 3,
      demonstrated: ["Correct definition and core mechanism."], gaps: ["Spacing effect", "Concrete study routines"], next: ["Spaced repetition"] }),
  },
  {
    concept: "bayes", daysAgo: 3, to: "needs_review",
    presentation: "Bayesian inference combines a prior with the likelihood of the data. The posterior is just the likelihood, so the prior only matters a little.",
    qa: [["If a disease affects 1 in 1000 people and a test is 99% accurate, why is a positive result still probably a false alarm?", "Because the test is wrong one percent of the time, so it is always wrong."]],
    rep: report({ acc: 50, und: 55, app: 48, ct: 52, ev: [["The posterior is just the likelihood"], ["combines a prior with the likelihood of the data"], ["the test is wrong one percent of the time"], ["so the prior only matters a little"]], level: 2,
      demonstrated: ["Knows the ingredients: prior and likelihood."],
      issues: [{ type: "incorrect", quote: "The posterior is just the likelihood", explanation: "The posterior is proportional to likelihood × prior; with rare events the prior dominates.", correction: "Posterior ∝ likelihood × prior, normalised by the evidence. Base rates matter a lot for rare conditions.", serious: true }],
      gaps: ["Base-rate neglect"], next: ["Base-rate fallacy"] }),
  },
  {
    concept: "bayes", daysAgo: 1, to: "needs_review",
    presentation: "The posterior is proportional to the likelihood times the prior. With a rare disease, most positives are false positives because there are so many healthy people. I still think that with enough data the prior never matters at all.",
    qa: [["When can a strong prior keep mattering even with lots of data?", "If the data is not informative about the parameter or the prior puts zero probability on the truth."]],
    rep: report({ acc: 76, und: 78, app: 72, ct: 70, ev: [["The posterior is proportional to the likelihood times the prior"], ["most positives are false positives because there are so many healthy people"], ["most positives are false positives"], ["the prior puts zero probability on the truth"]], level: 3,
      demonstrated: ["Correct proportionality.", "Explains the base-rate effect with an example."],
      issues: [{ type: "incomplete", quote: "with enough data the prior never matters at all", explanation: "Usually the data dominates, but not with zero-probability priors or weakly identified models — as the learner then noted.", correction: "Data typically overwhelms the prior, except when the prior excludes the truth or the data carry little information.", serious: false }],
      gaps: ["Conjugate priors"], next: ["Conjugate priors"] }),
  },
  {
    concept: "clt", daysAgo: 2, to: "mastered",
    presentation: "Cognitive load theory says working memory holds only a few elements. Intrinsic load comes from the material, extraneous load from bad design. Worked examples reduce extraneous load for novices, but experts can find them redundant.",
    qa: [["Why can worked examples become harmful for experts?", "That is the expertise reversal effect: extra guidance becomes redundant and adds extraneous load."]],
    rep: report({ acc: 86, und: 84, app: 82, ct: 85, ev: [["working memory holds only a few elements"], ["Intrinsic load comes from the material, extraneous load from bad design"], ["Worked examples reduce extraneous load for novices"], ["extra guidance becomes redundant and adds extraneous load"]], level: 4,
      demonstrated: ["Distinguishes intrinsic and extraneous load.", "Knows the expertise reversal effect."] }),
  },
  {
    concept: "oc", daysAgo: 6, to: "needs_review",
    presentation: "Opportunity cost is the money you spend on something. If I buy a phone for 500 dollars, the opportunity cost is 500 dollars.",
    qa: [["What is the opportunity cost of spending a free afternoon studying?", "Nothing, because it was free."]],
    rep: report({ acc: 40, und: 45, app: 42, ct: 38, ev: [["Opportunity cost is the money you spend on something"], ["the opportunity cost is 500 dollars"], ["Nothing, because it was free"], ["Nothing, because it was free"]], level: 1,
      demonstrated: ["Connects choices with costs."],
      issues: [{ type: "incorrect", quote: "Opportunity cost is the money you spend on something", explanation: "Opportunity cost is the value of the best forgone alternative, not the price paid.", correction: "It is what you give up — e.g. the next best use of that money or time.", serious: true }],
      gaps: ["Forgone alternatives", "Time as a resource"], next: ["Sunk cost fallacy"] }),
  },
  {
    concept: "oc", daysAgo: 1, to: "needs_review",
    presentation: "Opportunity cost is about what you give up. If I study instead of working a shift, I lose the wage. But when buying a phone, the opportunity cost is still just the money you spend on it.",
    qa: [["What else, besides the price, could the phone's opportunity cost include?", "Maybe the time to set it up."]],
    rep: report({ acc: 64, und: 66, app: 70, ct: 55, ev: [["Opportunity cost is about what you give up"], ["If I study instead of working a shift, I lose the wage"], ["I lose the wage"], ["Maybe the time to set it up"]], level: 2,
      demonstrated: ["Correct for time trade-offs."],
      issues: [{ type: "incorrect", quote: "the opportunity cost is still just the money you spend on it", explanation: "The cost is the best alternative use of that money (a course, savings with interest), not the number itself.", correction: "Name the forgone alternative, not the price tag.", serious: true }],
      gaps: ["Applying the concept to money decisions"], next: ["Marginal analysis"] }),
  },
  {
    concept: "hash", daysAgo: 5, to: "needs_review",
    presentation: "A hash function encrypts data so you can decrypt it later with a key. SHA-256 is an example.",
    qa: [["Can you recover the original input from a SHA-256 digest?", "Yes, with the right key."]],
    rep: report({ acc: 48, und: 52, app: 60, ct: 45, ev: [["A hash function encrypts data so you can decrypt it later"], ["SHA-256 is an example"], ["SHA-256 is an example"], ["Yes, with the right key"]], level: 1,
      demonstrated: ["Knows SHA-256 is a hash function."],
      issues: [{ type: "incorrect", quote: "A hash function encrypts data so you can decrypt it later with a key", explanation: "Hashing is one-way and keyless; it is not encryption.", correction: "Hashes are designed to be infeasible to invert; use them for integrity and password storage (with salt).", serious: true }],
      gaps: ["Preimage and collision resistance"], next: ["Salting and key stretching"] }),
  },
  {
    concept: "hash", daysAgo: 1, to: "mastered",
    presentation: "A cryptographic hash is a one-way function: easy to compute, infeasible to invert, and collisions are hard to find. We store salted password hashes so a leaked database does not reveal passwords.",
    qa: [["Why add a salt before hashing passwords?", "So identical passwords get different hashes and precomputed rainbow tables stop working."], ["Why is a fast hash like SHA-256 still a poor choice for passwords?", "Attackers can try billions per second, so you want a slow function like bcrypt or Argon2."]],
    rep: report({ acc: 90, und: 84, app: 86, ct: 82, ev: [["easy to compute, infeasible to invert"], ["collisions are hard to find"], ["We store salted password hashes"], ["you want a slow function like bcrypt or Argon2"]], level: 4,
      demonstrated: ["One-way property and collision resistance.", "Correct password-storage practice."] }),
  },
];

export async function hasSampleData(d: AppDB = db) {
  return (await d.concepts.where("dataset").equals("sample").count()) > 0;
}

export async function loadSampleData(d: AppDB = db): Promise<{ concepts: number; sessions: number; evaluations: number }> {
  if (await hasSampleData(d)) await removeSampleData(d);
  const now = Date.now();
  await d.transaction("rw", [d.sessions, d.segments, d.concepts, d.conceptSources, d.challenges, d.defense, d.evaluations, d.masteryHistory], async () => {
    for (const s of SESSIONS) {
      const created = now - s.daysAgo * DAY;
      await d.sessions.add({ id: s.id, dataset: "sample", title: s.title, createdAt: created, endedAt: created + 110_000, durationS: 110, language: s.lang, translationMode: "auto", status: "ended", segmentCount: s.segs.length });
      await d.segments.bulkAdd(s.segs.map(([start, text, tr], i) => ({ sessionId: s.id, segId: i, start, end: start + 10, language: s.lang, text, source: "final", translation: tr, translationLang: s.lang === "en" ? "vi" : "en", createdAt: created })));
    }
    for (const c of CONCEPTS) {
      const id = `${P}c-${c.key}`;
      const created = now - c.daysAgo * DAY;
      await d.concepts.add({ id, dataset: "sample", keyword: c.keyword, normKey: normKey(c.keyword), category: c.category, description: c.description, status: "new", archived: false, createdAt: created, updatedAt: created, lastPracticedAt: c.practicedDaysAgo != null ? now - c.practicedDaysAgo * DAY : undefined });
      if (c.src) {
        const sess = SESSIONS.find((s) => s.id === c.src![0])!;
        const seg = sess.segs[c.src[1]];
        await d.conceptSources.add({ conceptId: id, sessionId: sess.id, sessionTitle: sess.title, segId: c.src[1], timestamp: seg[0], context: seg[1], addedAt: created, origin: "ai" });
      }
    }
    let n = 0;
    const statusNow: Record<string, ConceptStatus> = {};
    for (const a of ATTEMPTS) {
      const cid = `${P}c-${a.concept}`;
      const concept = CONCEPTS.find((c) => c.key === a.concept)!;
      const at = now - a.daysAgo * DAY;
      const chId = `${P}ch-${n++}`;
      await d.challenges.add({ id: chId, dataset: "sample", conceptId: cid, keyword: concept.keyword, mode: "smart", phase: "done", createdAt: at - 40 * 60_000, language: "en",
        researchPlannedS: 1800, researchUsedS: 1500, presentationPlannedS: 300, presentationUsedS: 240, questionCount: a.qa.length, answerSeconds: 120,
        notes: "", objectives: {}, presentationTranscript: a.presentation, finishedAt: at });
      await d.defense.bulkAdd(a.qa.map(([q, ans], i) => ({ challengeId: chId, index: i, question: q, level: 2 + i, focus: i ? "limitation" : "missing_causal_explanation", referencedClaim: "", answer: ans, askedAt: at - 5 * 60_000, answeredAt: at - 4 * 60_000, provider: "sample", model: "sample data" })));
      const evId = await d.evaluations.add({ dataset: "sample", challengeId: chId, conceptId: cid, keyword: concept.keyword, createdAt: at, provider: "sample", model: "sample data (not an AI assessment)",
        rubricVersion: "rubric-v1", usedCorrections: false, overall: a.rep.overall, complete: a.rep.complete, report: a.rep, proposedStatus: a.to, appliedStatus: a.to });
      const from = statusNow[cid] ?? "new";
      if (from !== a.to) await d.masteryHistory.add({ dataset: "sample", conceptId: cid, at, from, to: a.to, evaluationId: evId as number, reason: "Sample data" });
      statusNow[cid] = a.to;
    }
    for (const c of CONCEPTS) {
      const id = `${P}c-${c.key}`;
      const extra = c.status === "mastered" ? { masteredAt: now - (c.practicedDaysAgo ?? 0) * DAY } : {};
      await d.concepts.update(id, { status: c.status, ...extra });
    }
  });
  return { concepts: CONCEPTS.length, sessions: SESSIONS.length, evaluations: ATTEMPTS.length };
}

/** Deletes ONLY records tagged as sample data (and their dependants). Real data is never touched. */
export async function removeSampleData(d: AppDB = db) {
  await d.transaction("rw", d.tables, async () => {
    const sessions = await d.sessions.where("dataset").equals("sample").primaryKeys();
    const concepts = await d.concepts.where("dataset").equals("sample").primaryKeys();
    const challenges = await d.challenges.where("dataset").equals("sample").primaryKeys();
    for (const s of sessions) {
      await d.segments.where("sessionId").equals(s).delete();
      await d.analyses.where("sessionId").equals(s).delete();
      await d.chats.where("scope").equals(`session:${s}`).delete();
    }
    for (const c of concepts) await d.conceptSources.where("conceptId").equals(c).delete();
    for (const ch of challenges) {
      await d.defense.where("challengeId").equals(ch).delete();
      await d.references.where("challengeId").equals(ch).delete();
    }
    await d.sessions.bulkDelete(sessions);
    await d.concepts.bulkDelete(concepts);
    await d.challenges.bulkDelete(challenges);
    await d.evaluations.where("dataset").equals("sample").delete();
    await d.masteryHistory.where("dataset").equals("sample").delete();
  });
}

// ------------------------------------------------------------------------------- Defense Testing Mode
// Scenarios live in testScenarios.ts; these aliases keep the original Overfitting scenario addressable.
import { TEST_SCENARIOS } from "./testScenarios";
const OVERFIT = TEST_SCENARIOS.find((s) => s.id === "overfitting")!;
export const TEST_TOPIC = OVERFIT.topic;
export const TEST_PRESENTATION = OVERFIT.presentation;
export const TEST_SAMPLE_ANSWERS = [...OVERFIT.answers.correct];
