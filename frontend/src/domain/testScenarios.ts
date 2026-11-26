// Testing mode scenarios for Knowledge Defense. Only the INPUTS are predefined (a presentation and labelled sample
// answers); every question and every assessment comes from the real AI provider. Test attempts are stored with
// dataset = "test" and never touch real progress or mastery.
import type { SampleQuality } from "../llm/api";

export interface TestScenario {
  id: string;
  topic: string;
  /** What this scenario is designed to exercise in the examiner. */
  profile: string;
  /** What a good examiner should do. Shown to the tester as the expected behaviour. */
  expect: string;
  presentation: string;
  /** Predefined test answers. They are generic to the topic; "adapt to question" generates matching ones instead. */
  answers: Record<SampleQuality, string[]>;
}

export const TEST_SCENARIOS: TestScenario[] = [
  {
    id: "gradient-descent",
    topic: "Gradient Descent",
    profile: "Mostly correct, with one subtle misconception.",
    expect: "Catch the claim that a larger learning rate always converges faster, and probe local minima or saddle points.",
    presentation:
      "So gradient descent is the basic optimisation method behind most machine learning training. You have a loss function that measures how wrong the model is, and you compute the gradient, which tells you the direction in which the loss increases fastest. Then you take a step in the opposite direction and repeat. The size of that step is the learning rate. In practice we use stochastic or mini-batch gradient descent, where each step uses a small batch of examples instead of the whole dataset, which is much cheaper and adds some noise that can actually help. One thing to remember is that a larger learning rate always makes the model converge faster, so you generally want it as big as possible. Methods like momentum and Adam build on the same idea by smoothing or adapting the steps.",
    answers: {
      correct: [
        "No, a larger learning rate does not always converge faster. Past a certain size the steps overshoot the minimum, so the loss oscillates or even diverges. That is why people use learning-rate schedules or warm-up.",
        "Mini-batch gradient descent estimates the gradient from a small sample, so each step is cheaper and noisier. That noise can help it escape sharp minima and saddle points, but it also means the loss curve is not smooth.",
      ],
      incomplete: [
        "If the learning rate is too large, training can become unstable. So you have to be a bit careful with it.",
        "Mini-batches are just faster than using the whole dataset.",
      ],
      incorrect: [
        "Yes, a bigger learning rate is always better because the model reaches the minimum in fewer steps. The only cost is a bit of noise.",
        "Gradient descent always finds the global minimum as long as you train long enough, so local minima are not really a problem.",
      ],
    },
  },
  {
    id: "rag",
    topic: "Retrieval-Augmented Generation (RAG)",
    profile: "Accurate explanation; needs advanced application questions.",
    expect: "Ask about application and trade-offs (chunking, retrieval quality, evaluation, stale or conflicting sources), not definitions.",
    presentation:
      "Retrieval-augmented generation, or RAG, is a way to give a language model access to knowledge it was not trained on. You split your documents into chunks, turn each chunk into an embedding vector, and store them in a vector index. When a user asks a question, you embed the question, retrieve the most similar chunks, and put them into the prompt so the model answers using that context. The main benefits are that the knowledge can be updated without retraining, answers can cite their sources, and hallucination is reduced, although not eliminated, because the model can still ignore or misread the context. Many systems also add a re-ranking step or hybrid search that combines keyword search with embeddings, since pure vector similarity can miss exact terms like product codes.",
    answers: {
      correct: [
        "I would evaluate retrieval and generation separately: recall at k on a labelled set of questions for the retriever, and faithfulness to the retrieved context for the answers. If retrieval is wrong, a better prompt will not fix it.",
        "Chunk size is a trade-off. Small chunks are precise but lose surrounding context, large chunks keep context but dilute similarity and use more of the context window, so I would test a few sizes with some overlap on real queries.",
      ],
      incomplete: [
        "You could check whether the answers look right to users and adjust the prompt if they do not.",
        "Chunks should be not too big and not too small.",
      ],
      incorrect: [
        "Once you use RAG the model cannot hallucinate anymore, because everything it says comes from the documents.",
        "Embedding similarity always finds the most relevant chunk, so keyword search is unnecessary in a RAG system.",
      ],
    },
  },
  {
    id: "overfitting",
    topic: "Overfitting in Machine Learning",
    profile: "Clear misconceptions.",
    expect: "Challenge \"high training accuracy always means overfitting\" and \"regularization always improves accuracy\".",
    presentation:
      "Overfitting happens when a machine learning model learns the training data too closely, including noise. This can make training accuracy very high while performance on unseen data becomes worse. We can reduce overfitting by using regularization, collecting more data, cross-validation, or simplifying the model. However, I think a model with high training accuracy is always overfitting, and regularization always improves the accuracy of every model.",
    answers: {
      correct: [
        "Not always. High training accuracy alone does not prove overfitting. You have to compare it with validation or test accuracy; if both are high, the model may simply fit the problem well.",
        "Regularization adds a penalty that limits model complexity, which usually lowers variance. But too much regularization causes underfitting, so it does not improve the accuracy of every model.",
      ],
      incomplete: [
        "You need to look at other data too, not only training accuracy.",
        "Regularization makes the model simpler.",
      ],
      incorrect: [
        "Yes, if training accuracy is close to one hundred percent the model is overfitting, there is no other explanation.",
        "Cross-validation prevents overfitting, so if you use it the model cannot overfit.",
      ],
    },
  },
  {
    id: "quantum",
    topic: "Quantum Computing",
    profile: "Incomplete explanation; needs diagnostic questions.",
    expect: "Diagnose what is missing (superposition vs. measurement, entanglement, interference, which problems actually get a speed-up).",
    presentation:
      "Quantum computing uses qubits instead of normal bits. A normal bit is zero or one, but a qubit can be zero and one at the same time, which is called superposition. Because of this, a quantum computer can try all possible answers at once, so it will be much faster than classical computers for basically everything. Companies like IBM and Google are building them, but they are still very sensitive to noise and need to be kept extremely cold. I think in a few years they will replace normal computers.",
    answers: {
      correct: [
        "Measuring a qubit gives only one outcome, so you cannot read out all answers at once. Quantum algorithms use interference to make wrong answers cancel and the right ones more likely before measuring.",
        "The speed-up is only for specific problems, like factoring with Shor's algorithm or simulating molecules. For everyday tasks such as web browsing there is no advantage, so they will not replace classical computers.",
      ],
      incomplete: [
        "You measure the qubit at the end and get the result.",
        "They are faster for some problems, like cryptography.",
      ],
      incorrect: [
        "Because of superposition the computer checks every answer in parallel and then just reads out the best one.",
        "Entanglement lets qubits send information faster than light, which is why quantum computers are fast.",
      ],
    },
  },
  {
    id: "critical-thinking",
    topic: "Critical Thinking",
    profile: "Real-world reasoning.",
    expect: "Ask the learner to apply the ideas to a concrete situation (evaluating a claim, a source or a statistic) rather than recite definitions.",
    presentation:
      "Critical thinking is the habit of evaluating claims instead of accepting them automatically. When I read something, I try to ask who is making the claim, what evidence they have, and whether there are other explanations. A big part of it is noticing common errors, like confusing correlation with causation, generalising from one example, or attacking the person instead of the argument. It also means being aware of your own biases, for example confirmation bias, where we look for information that agrees with what we already believe. I think critical thinking is important because there is so much information online now, and a lot of it is misleading.",
    answers: {
      correct: [
        "I would first check whether the study was randomised or only observational. If people who drink coffee also differ in income or sleep, those could explain the result, so the headline should say associated with, not causes.",
        "I would deliberately search for the strongest version of the opposing view, ideally from a credible source, and ask what evidence would change my mind before I read it. That reduces confirmation bias.",
      ],
      incomplete: [
        "I would be careful and not believe it immediately.",
        "I try to read different sources.",
      ],
      incorrect: [
        "If a study finds that two things happen together, that proves one causes the other, otherwise they would not be correlated.",
        "If an expert says it, then it is true, so checking the evidence yourself is not necessary.",
      ],
    },
  },
];

export const scenarioById = (id?: string) => TEST_SCENARIOS.find((s) => s.id === id);
