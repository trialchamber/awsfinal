
"use strict";

// Replace with your API Gateway URL.
const API_URL = "YOUR_API_GATEWAY_URL";

// Current quiz being displayed.
let currentQuiz = null;


// -------------------------------
// API COMMUNICATION
// -------------------------------

async function apiRequest(path, options = {}) {

    const response = await fetch(API_URL + path, {
        ...options,
        headers: {
            "Content-Type": "application/json"
        }
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Request failed.");
    }

    return data;
}


// -------------------------------
// NAVIGATION
// -------------------------------

function showSection(section) {

    document.getElementById("home-section")
        .classList.toggle("hidden", section !== "home");

    document.getElementById("saved-section")
        .classList.toggle("hidden", section !== "saved");

    document.getElementById("home-tab")
        .classList.toggle("active", section === "home");

    document.getElementById("saved-tab")
        .classList.toggle("active", section === "saved");

    if (section === "saved") {
        loadQuizzes();
    }
}

document.getElementById("home-tab").onclick =
    () => showSection("home");

document.getElementById("saved-tab").onclick =
    () => showSection("saved");


// -------------------------------
// GENERATE QUIZ
// -------------------------------

document.getElementById("generate").onclick =
    async function () {

        const title = document.getElementById("title")
            .value.trim();

        const notes = document.getElementById("notes")
            .value.trim();

        const message = document.getElementById("message");

        if (!notes) {
            message.textContent = "Please enter your notes.";
            return;
        }

        if (notes.length > 20000) {
            message.textContent = "Notes are too long.";
            return;
        }

        this.disabled = true;
        message.textContent = "AI is generating your quiz...";

        document.getElementById("quiz-area")
            .classList.add("hidden");

        try {

            // POST /notes

            const data = await apiRequest("/notes", {
                method: "POST",

                body: JSON.stringify({
                    title: title || "Untitled Quiz",
                    notes: notes
                })
            });

            currentQuiz = data.quiz;

            displayQuiz(currentQuiz);

            document.getElementById("quiz-area")
                .classList.remove("hidden");

            message.textContent = "Your quiz was generated and saved!";

        } catch (error) {

            message.textContent = error.message;

        } finally {

            this.disabled = false;

        }
    };


// -------------------------------
// DISPLAY QUESTIONS
// -------------------------------

function displayQuiz(quiz) {

    const container = document.getElementById("questions");

    container.replaceChildren();

    document.getElementById("results").textContent = "";

    quiz.questions.forEach((question, index) => {

        const card = document.createElement("div");
        card.className = "question";

        const heading = document.createElement("h3");
        heading.textContent = `${index + 1}. ${question.question}`;

        card.appendChild(heading);

        question.choices.forEach((choice, choiceIndex) => {

            const label = document.createElement("label");
            label.className = "choice";

            const radio = document.createElement("input");
            radio.type = "radio";
            radio.name = `question-${index}`;
            radio.value = choiceIndex;

            const text = document.createElement("span");
            text.textContent = choice;

            label.append(radio, text);
            card.appendChild(label);

        });

        container.appendChild(card);

    });

    document.getElementById("submit-quiz")
        .disabled = false;
}


// -------------------------------
// GRADE QUIZ
// -------------------------------

document.getElementById("submit-quiz").onclick =
    function () {

        if (!currentQuiz) return;

        let score = 0;

        currentQuiz.questions.forEach((question, index) => {

            const selected = document.querySelector(
                `input[name="question-${index}"]:checked`
            );

            const correctIndex = question.choices.indexOf(
                question.correct_answer
            );

            const card = document.querySelectorAll(".question")[index];

            card.querySelectorAll(".choice").forEach(
                (label, choiceIndex) => {

                    const radio = label.querySelector("input");
                    radio.disabled = true;

                    if (choiceIndex === correctIndex) {
                        label.classList.add("correct");
                    }

                    if (
                        selected &&
                        Number(selected.value) === choiceIndex &&
                        choiceIndex !== correctIndex
                    ) {
                        label.classList.add("incorrect");
                    }
                }
            );

            if (
                selected &&
                Number(selected.value) === correctIndex
            ) {
                score++;
            }

        });

        document.getElementById("results").textContent =
            `Your Score: ${score}/5`;

        this.disabled = true;
    };


// -------------------------------
// RETRIEVE SAVED QUIZZES
// -------------------------------

async function loadQuizzes() {

    const container = document.getElementById("saved-quizzes");

    container.textContent = "Loading quizzes...";

    try {

        // GET /quizzes

        const data = await apiRequest("/quizzes");

        container.replaceChildren();

        if (!data.quizzes.length) {
            container.textContent = "No saved quizzes yet.";
            return;
        }

        data.quizzes.forEach(quiz => {

            const card = document.createElement("div");
            card.className = "saved-card";

            const heading = document.createElement("h3");
            heading.textContent = quiz.title;

            const details = document.createElement("p");
            details.textContent =
                `${quiz.questions.length} questions | ${new Date(quiz.createdAt).toLocaleString()}`;

            const button = document.createElement("button");
            button.textContent = "Review Quiz";

            button.onclick = () => {

                currentQuiz = quiz;

                showSection("home");

                displayQuiz(quiz);

                document.getElementById("quiz-area")
                    .classList.remove("hidden");

            };

            card.append(heading, details, button);
            container.appendChild(card);

        });

    } catch (error) {

        container.textContent = error.message;

    }
}


// -------------------------------
// REFRESH SAVED QUIZZES
// -------------------------------

document.getElementById("refresh").onclick = loadQuizzes;
