import { JAKE_RESUME_LICENSE, JAKE_RESUME_TEX } from "./templates-data";

export interface Template {
  id: string;
  name: string;
  category: string;
  description: string;
  author: string;
  authorUrl?: string;
  license: string;
  sourceUrl?: string;
  basedOn?: { name: string; url: string };
  note?: string;
  files: Record<string, string>;
}

export const MORE_SOURCES: { name: string; url: string; text: string }[] = [
  {
    name: "Overleaf Template Gallery",
    url: "https://www.overleaf.com/latex/templates",
    text: "Journals, theses, posters and more from the community. Each template lists its own license.",
  },
  {
    name: "LaTeX Templates (latextemplates.com)",
    url: "https://latextemplates.com/",
    text: "909 free templates in 22 categories, each with its upstream author and license (mostly MIT and LPPL).",
  },
];

const BY_US = "Jacaranda";
const LICENSE_US = "Free to use, no attribution needed";

export const TEMPLATES: Template[] = [
  {
    id: "article",
    name: "Article",
    category: "Papers",
    description: "A clean paper with an abstract, sections, a table and a reference list.",
    author: BY_US,
    license: LICENSE_US,
    files: {
      "main.tex": String.raw`\documentclass[11pt]{article}
\usepackage[a4paper,margin=2.5cm]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage[hidelinks]{hyperref}

\title{Title of the Paper}
\author{Your Name \\ Your Institution}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
A short summary of the problem, the method and the main result.
\end{abstract}

\section{Introduction}
Introduce the topic and state the question you answer. Cite related work~\cite{knuth84}.

\section{Method}
Describe what you did. Equations are numbered and can be referenced:
\begin{equation}
  E = mc^2 \label{eq:energy}
\end{equation}
Equation~\ref{eq:energy} is the best known formula in physics.

\section{Results}
Table~\ref{tab:results} shows the results.

\begin{table}[h]
  \centering
  \begin{tabular}{lrr}
    \toprule
    Case & Time (s) & Error (\%) \\
    \midrule
    A & 1.2 & 0.5 \\
    B & 3.4 & 0.2 \\
    \bottomrule
  \end{tabular}
  \caption{An example table.}
  \label{tab:results}
\end{table}

\section{Conclusion}
Summarise what you found and what comes next.

\begin{thebibliography}{9}
\bibitem{knuth84} Donald E. Knuth. \emph{The \TeX book}. Addison-Wesley, 1984.
\end{thebibliography}

\end{document}
`,
    },
  },
  {
    id: "assignment",
    name: "Assignment",
    category: "Coursework",
    description: "Homework and problem sets, with a header block and problem and solution environments.",
    author: BY_US,
    license: LICENSE_US,
    files: {
      "main.tex": String.raw`\documentclass[11pt]{article}
\usepackage[a4paper,margin=2.5cm]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage[hidelinks]{hyperref}

\newcommand{\course}{Course Name}
\newcommand{\assignment}{Assignment 1}
\newcommand{\student}{Your Name}
\newcommand{\studentid}{Student number}

\newenvironment{problem}[1]{\bigskip\noindent\textbf{Problem #1.}\ }{\par}
\newenvironment{solution}{\par\smallskip\noindent\textit{Solution.}\ }{\hfill$\blacksquare$\par}

\begin{document}

\noindent
\begin{tabular}{@{}ll}
  \textbf{\course} & \textbf{\assignment} \\
  \student & \studentid \\
\end{tabular}
\hfill \today
\hrule
\bigskip

\begin{problem}{1}
Show that the sum of the first $n$ odd numbers is $n^2$.
\end{problem}
\begin{solution}
By induction. For $n=1$ the sum is $1=1^2$. If the sum of the first $n$ odd numbers is $n^2$, then
\[
  n^2 + (2n+1) = (n+1)^2,
\]
which is the claim for $n+1$.
\end{solution}

\begin{problem}{2}
State and prove the quadratic formula.
\end{problem}
\begin{solution}
Write your answer here.
\end{solution}

\end{document}
`,
    },
  },
  {
    id: "report",
    name: "Report",
    category: "Reports",
    description: "A longer report split into chapter files, with a table of contents and a BibTeX bibliography.",
    author: BY_US,
    license: LICENSE_US,
    files: {
      "main.tex": String.raw`\documentclass[11pt,a4paper]{report}
\usepackage[margin=2.5cm]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage[hidelinks]{hyperref}

\title{Title of the Report}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle
\tableofcontents

\input{chapters/introduction}
\input{chapters/methods}

\bibliographystyle{plain}
\bibliography{references}

\end{document}
`,
      "chapters/introduction.tex": String.raw`% !TEX root = ../main.tex
\chapter{Introduction}
\label{ch:intro}

Start with the background and the aim of the report. You can cite sources~\cite{lamport94}
and refer to other chapters, for example Chapter~\ref{ch:methods}.
`,
      "chapters/methods.tex": String.raw`% !TEX root = ../main.tex
\chapter{Methods}
\label{ch:methods}

\section{Data}
Describe where the data came from.

\section{Analysis}
Describe how you analysed it.
`,
      "references.bib": String.raw`@book{lamport94,
  author    = {Leslie Lamport},
  title     = {{\LaTeX}: A Document Preparation System},
  publisher = {Addison-Wesley},
  year      = {1994},
  edition   = {2nd},
}
`,
    },
  },
  {
    id: "presentation",
    name: "Presentation",
    category: "Slides",
    description: "A Beamer slide deck with a title slide, bullet points, a block and an equation.",
    author: BY_US,
    license: LICENSE_US,
    files: {
      "main.tex": String.raw`\documentclass{beamer}
\usetheme{Madrid}

\title{Title of the Talk}
\subtitle{A subtitle}
\author{Your Name}
\institute{Your Institution}
\date{\today}

\begin{document}

\begin{frame}
  \titlepage
\end{frame}

\begin{frame}{Outline}
  \tableofcontents
\end{frame}

\section{Motivation}
\begin{frame}{Why this matters}
  \begin{itemize}
    \item The first key point
    \item The second key point
    \item The third key point
  \end{itemize}
\end{frame}

\section{Results}
\begin{frame}{A result}
  \begin{block}{Theorem}
    For every $n \ge 1$,
    \[
      \sum_{k=1}^{n} k = \frac{n(n+1)}{2}.
    \]
  \end{block}
\end{frame}

\begin{frame}{Thank you}
  Questions?
\end{frame}

\end{document}
`,
    },
  },
  {
    id: "letter",
    name: "Letter",
    category: "Letters",
    description: "A formal letter with sender, recipient, opening and closing.",
    author: BY_US,
    license: LICENSE_US,
    files: {
      "main.tex": String.raw`\documentclass[11pt]{letter}
\usepackage[a4paper,margin=2.5cm]{geometry}

\signature{Your Name}
\address{Your Name \\ 1 Example Street \\ City, Postcode}

\begin{document}

\begin{letter}{Recipient Name \\ Company \\ 2 Sample Road \\ City, Postcode}

\opening{Dear Sir or Madam,}

I am writing to you about \ldots{} Explain the purpose of the letter in the first paragraph.

Add the details in the second paragraph, and say what you would like to happen next.

\closing{Yours faithfully,}

\end{letter}

\end{document}
`,
    },
  },
  {
    id: "jakes-resume",
    name: "Resume (Jake's Resume)",
    category: "CVs",
    description: "A one-page, plain, ATS-friendly résumé for jobs and internships. Replace the sample text.",
    author: "Jake Gutierrez",
    authorUrl: "https://github.com/jakegut",
    license: "MIT",
    sourceUrl: "https://github.com/jakegut/resume",
    basedOn: { name: "sb2nov/resume by Sourabh Bajaj", url: "https://github.com/sb2nov/resume" },
    note: "Needs a few packages that the minimal install lacks. The first compile offers to install them.",
    files: {
      "main.tex": JAKE_RESUME_TEX,
      "LICENSE-jakes-resume.txt": JAKE_RESUME_LICENSE,
    },
  },
];
