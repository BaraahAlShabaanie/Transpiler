const CPP_KEYWORDS = new Set([
  "int", "float", "double", "string", "bool", "char", "void", "const",
  "if", "else", "for", "while", "do", "return", "break", "continue",
  "cout", "cin", "endl", "true", "false", "using", "namespace", "std", "main"
]);

// Strips comments and produces:
// - codeLine: code without comments (used for transpilation)
// - cleanLine: code with string contents emptied (prevents false positives during validation)
function preprocessLine(rawLine, inBlockComment) {
  let codeLine = "";
  let cleanLine = "";
  let inQuotes = false;
  let quoteChar = "";
  let i = 0;

  while (i < rawLine.length) {
    const ch = rawLine[i];
    const next = rawLine[i + 1];

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (!inQuotes) {
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuotes = true;
        quoteChar = ch;
        codeLine += ch;
        cleanLine += ch;
        i++;
        continue;
      }
      codeLine += ch;
      cleanLine += ch;
      i++;
    } else {
      codeLine += ch;
      if (ch === "\\" && i + 1 < rawLine.length) {
        codeLine += rawLine[i + 1];
        i += 2;
        continue;
      }
      if (ch === quoteChar) {
        cleanLine += ch;
        inQuotes = false;
        quoteChar = "";
      }
      i++;
    }
  }

  return {
    codeLine: codeLine.trim(),
    cleanLine: cleanLine.trim(),
    inBlockComment,
    unclosedQuote: inQuotes ? quoteChar : null
  };
}

// Search variable from innermost scope to outermost
function findVar(scopes, name) {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i][name]) return scopes[i][name];
  }
  return null;
}

// --- Semantic Validation Helpers ---

function checkUndeclaredVars(text, lineNum, scopes, errors) {
  const words = text.match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) || [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!CPP_KEYWORDS.has(w) && !findVar(scopes, w)) {
      errors.push(`[Semantic Error] Line ${lineNum}: Variable '${w}' is not declared.`);
    }
  }
}

function checkDivisionByZero(text, lineNum, errors) {
  if (/(\/|%)\s*0+(\.0+)?(?![\d.])/.test(text)) {
    errors.push(`[Semantic Error] Line ${lineNum}: Math error (division by zero).`);
  }
}

function checkTypeMismatch(varType, valueExpr, lineNum, errors) {
  const val = valueExpr.trim();
  const isNumeric = varType === "int" || varType === "float" || varType === "double";

  if (isNumeric && (val.includes('""') || val.includes("''"))) {
    errors.push(`[Semantic Error] Line ${lineNum}: Cannot assign a string to numeric variable of type ${varType}.`);
  }
  if (varType === "string" && /^[-+]?\d+(\.\d+)?$/.test(val)) {
    errors.push(`[Semantic Error] Line ${lineNum}: Cannot assign a number to a string variable without quotes.`);
  }
  if (varType === "bool" && (val.includes('""') || val.includes("''"))) {
    errors.push(`[Semantic Error] Line ${lineNum}: Cannot assign a string to a boolean variable of type bool.`);
  }
}

// --- Parsing Helpers ---

function extractParenContent(line) {
  const start = line.indexOf("(");
  const end = line.lastIndexOf(")");
  if (start === -1 || end === -1 || end < start) return null;
  return line.slice(start + 1, end).trim();
}

// Splits comma-separated declarations while ignoring commas inside parentheses
function splitTopLevelCommas(str) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

// Main validator: performs line-by-line lexical, syntax, and semantic checks
function checkErrors(sourceCode) {
  const lines = sourceCode.replace(/\r/g, "").split("\n");
  const errors = [];
  const scopes = [{}]; // Stack of variable scopes (index 0 = global)
  const braceStack = []; // Tracks opening brace line numbers and block types
  let inBlockComment = false;
  let blockCommentStart = 0;
  let pendingForScope = false; // Prevents pushing a duplicate scope when a 'for' loop's '{' is on the next line

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const wasInComment = inBlockComment;
    const processed = preprocessLine(lines[i], inBlockComment);

    if (!wasInComment && processed.inBlockComment) blockCommentStart = lineNum;
    inBlockComment = processed.inBlockComment;

    if (processed.unclosedQuote) {
      errors.push(`[Lexical Error] Line ${lineNum}: Unclosed quote (${processed.unclosedQuote}).`);
      continue;
    }

    let clean = processed.cleanLine.replace(/\bstd::/g, "").trim();

    if (clean === "" || clean.startsWith("#include") || clean.startsWith("using namespace")) {
      continue;
    }

    // Lexical checks: invalid symbols, malformed decimals, identifiers starting with digits
    if (/[@$`~]/.test(clean)) {
      errors.push(`[Lexical Error] Line ${lineNum}: Contains an unsupported character in C++.`);
      continue;
    }
    if (/\b\d+\.\d+\.\d+\b/.test(clean)) {
      errors.push(`[Lexical Error] Line ${lineNum}: Invalid floating-point number format.`);
    }
    if (/\b\d+[a-zA-Z_]+\b/.test(clean)) {
      errors.push(`[Lexical Error] Line ${lineNum}: Variable name or number cannot start with a digit followed by letters.`);
    }

    const openParens = (clean.match(/\(/g) || []).length;
    const closeParens = (clean.match(/\)/g) || []).length;
    if (openParens !== closeParens) {
      errors.push(`[Syntax Error] Line ${lineNum}: Unbalanced parentheses ( ).`);
    }

    // Handle leading closing braces and pop their scopes
    while (clean.startsWith("}")) {
      if (braceStack.length === 0) {
        errors.push(`[Syntax Error] Line ${lineNum}: Extra closing brace } without a matching opening brace.`);
      } else {
        braceStack.pop();
        if (scopes.length > 1) {
          scopes.pop();
        }
      }
      clean = clean.slice(1).trim();
    }

    if (clean === "") continue;

    if (clean === "{") {
      braceStack.push({ line: lineNum, context: "block" });
      if (pendingForScope) pendingForScope = false;
      else scopes.push({});
      continue;
    }

    if (/^(int|void)\s+main\s*\(\s*\)\s*\{?$/.test(clean)) {
      if (clean.endsWith("{")) {
        braceStack.push({ line: lineNum, context: "main()" });
        scopes.push({});
      }
      continue;
    }

    const hasTrailingOpenBrace = clean.endsWith("{");
    const stmt = hasTrailingOpenBrace ? clean.slice(0, -1).trim() : clean;

    // Control flow: if / else if / while
    const ctrlMatch = stmt.match(/^(if|else\s+if|while)\b/);
    if (ctrlMatch) {
      const cond = extractParenContent(stmt);
      if (cond === null) {
        errors.push(`[Syntax Error] Line ${lineNum}: Missing parentheses () around condition.`);
      } else if (cond === "") {
        errors.push(`[Syntax Error] Line ${lineNum}: Condition is empty.`);
      } else {
        checkUndeclaredVars(cond, lineNum, scopes, errors);
        checkDivisionByZero(cond, lineNum, errors);
      }
      if (hasTrailingOpenBrace) {
        braceStack.push({ line: lineNum, context: ctrlMatch[1] });
        scopes.push({});
      }
      continue;
    }

    if (stmt === "else" || stmt === "do") {
      if (hasTrailingOpenBrace) {
        braceStack.push({ line: lineNum, context: stmt });
        scopes.push({});
      }
      continue;
    }

    // Control flow: for loop (pushes scope early to register loop counter)
    if (/^for\b/.test(stmt)) {
      const inside = extractParenContent(stmt);
      scopes.push({});
      if (hasTrailingOpenBrace) {
        braceStack.push({ line: lineNum, context: "for" });
      } else {
        pendingForScope = true;
      }

      if (inside === null) {
        errors.push(`[Syntax Error] Line ${lineNum}: Missing parentheses () for 'for' loop.`);
        continue;
      }

      const parts = inside.split(";");
      if (parts.length !== 3) {
        errors.push(`[Syntax Error] Line ${lineNum}: Invalid 'for' loop syntax (must contain two semicolons ;).`);
        continue;
      }

      const initPart = parts[0].trim();
      const condPart = parts[1].trim();
      const updatePart = parts[2].trim();

      if (initPart !== "") {
        const forDecl = initPart.match(/^(int|float|double)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(=\s*(.+))?$/);
        if (forDecl) {
          if (forDecl[4]) checkUndeclaredVars(forDecl[4], lineNum, scopes, errors);
          scopes[scopes.length - 1][forDecl[2]] = { type: forDecl[1], isConst: false };
        } else {
          checkUndeclaredVars(initPart, lineNum, scopes, errors);
        }
      }
      if (condPart !== "") checkUndeclaredVars(condPart, lineNum, scopes, errors);
      if (updatePart !== "") checkUndeclaredVars(updatePart, lineNum, scopes, errors);
      continue;
    }

    // All remaining statements must terminate with a semicolon
    if (!stmt.endsWith(";")) {
      errors.push(`[Syntax Error] Line ${lineNum}: Missing semicolon ; at the end of the line.`);
      continue;
    }

    if (stmt === "break;" || stmt === "continue;") {
      continue;
    }

    // I/O statements: cout & cin
    if (/^cout\b/.test(stmt)) {
      if (stmt.includes(">>")) {
        errors.push(`[Syntax Error] Line ${lineNum}: Use << with cout instead of >>.`);
      } else if (!stmt.includes("<<")) {
        errors.push(`[Syntax Error] Line ${lineNum}: Missing output operator << after cout.`);
      } else {
        const body = stmt.replace(/^cout\b/, "").replace(/;$/, "");
        checkUndeclaredVars(body, lineNum, scopes, errors);
        checkDivisionByZero(body, lineNum, errors);
      }
      continue;
    }

    if (/^cin\b/.test(stmt)) {
      if (stmt.includes("<<")) {
        errors.push(`[Syntax Error] Line ${lineNum}: Use >> with cin instead of <<.`);
      } else if (!stmt.includes(">>")) {
        errors.push(`[Syntax Error] Line ${lineNum}: Missing input operator >> after cin.`);
      } else {
        const targets = stmt.replace(/^cin\b/, "").replace(/;$/, "").split(">>").map((t) => t.trim());
        for (let t = 0; t < targets.length; t++) {
          if (!targets[t]) continue;
          const info = findVar(scopes, targets[t]);
          if (!info) {
            errors.push(`[Semantic Error] Line ${lineNum}: Cannot read into undeclared variable '${targets[t]}'.`);
          } else if (info.isConst) {
            errors.push(`[Semantic Error] Line ${lineNum}: Cannot read into constant '${targets[t]}'.`);
          }
        }
      }
      continue;
    }

    // Variable declarations (supports multiple comma-separated variables and const)
    const declMatch = stmt.match(/^(const\s+)?(int|float|double|string|bool|char)\s+(.+);$/);
    if (declMatch) {
      const isConst = Boolean(declMatch[1]);
      const varType = declMatch[2];
      const items = splitTopLevelCommas(declMatch[3]);

      for (let k = 0; k < items.length; k++) {
        const item = items[k];
        const eqIdx = item.indexOf("=");
        const varName = (eqIdx === -1 ? item : item.slice(0, eqIdx)).trim();
        const rhs = eqIdx === -1 ? null : item.slice(eqIdx + 1).trim();

        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(varName)) {
          errors.push(`[Lexical Error] Line ${lineNum}: Invalid variable name '${varName}'.`);
          continue;
        }
        if (CPP_KEYWORDS.has(varName)) {
          errors.push(`[Syntax Error] Line ${lineNum}: Cannot use reserved keyword '${varName}' as a variable name.`);
          continue;
        }
        if (scopes[scopes.length - 1][varName]) {
          errors.push(`[Semantic Error] Line ${lineNum}: Variable '${varName}' is already declared.`);
          continue;
        }
        if (isConst && (rhs === null || rhs === "")) {
          errors.push(`[Semantic Error] Line ${lineNum}: Constant '${varName}' must be initialized with a value.`);
        }
        if (rhs !== null) {
          if (rhs === "" || /[+\-*/%=&|]$/.test(rhs)) {
            errors.push(`[Syntax Error] Line ${lineNum}: Incomplete value or expression for variable '${varName}'.`);
          } else {
            checkUndeclaredVars(rhs, lineNum, scopes, errors);
            checkDivisionByZero(rhs, lineNum, errors);
            checkTypeMismatch(varType, rhs, lineNum, errors);
          }
        }
        scopes[scopes.length - 1][varName] = { type: varType, isConst };
      }
      continue;
    }

    if (/^return\b/.test(stmt)) {
      const retVal = stmt.replace(/^return\b/, "").replace(/;$/, "").trim();
      if (retVal !== "") {
        checkUndeclaredVars(retVal, lineNum, scopes, errors);
        checkDivisionByZero(retVal, lineNum, errors);
      }
      continue;
    }

    // Assignments (=, +=, -=, *=, /=, %=)
    const assignMatch = stmt.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(\+|-|\*|\/|%)?=(?!=)\s*(.*);$/);
    if (assignMatch) {
      const varName = assignMatch[1];
      const rhs = assignMatch[3].trim();
      const info = findVar(scopes, varName);

      if (!info) {
        errors.push(`[Semantic Error] Line ${lineNum}: Variable '${varName}' is not declared.`);
      } else if (info.isConst) {
        errors.push(`[Semantic Error] Line ${lineNum}: Cannot modify constant '${varName}'.`);
      }

      if (rhs === "" || /[+\-*/%=&|]$/.test(rhs)) {
        errors.push(`[Syntax Error] Line ${lineNum}: Incomplete expression after assignment operator.`);
      } else {
        if ((assignMatch[2] === "/" || assignMatch[2] === "%") && /^0+(\.0+)?$/.test(rhs)) {
          errors.push(`[Semantic Error] Line ${lineNum}: Math error (division by zero).`);
        }
        checkUndeclaredVars(rhs, lineNum, scopes, errors);
        checkDivisionByZero(rhs, lineNum, errors);
        if (info && !assignMatch[2]) checkTypeMismatch(info.type, rhs, lineNum, errors);
      }
      continue;
    }

    // Increment / decrement statements (x++, x--)
    const incMatch = stmt.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(\+\+|--)\s*;$/);
    if (incMatch) {
      const info = findVar(scopes, incMatch[1]);
      if (!info) {
        errors.push(`[Semantic Error] Line ${lineNum}: Variable '${incMatch[1]}' is not declared.`);
      } else if (info.isConst) {
        errors.push(`[Semantic Error] Line ${lineNum}: Cannot modify constant '${incMatch[1]}'.`);
      }
      continue;
    }

    errors.push(`[Syntax Error] Line ${lineNum}: Invalid syntax or unsupported statement.`);
  }

  // End-of-file checks for unclosed blocks
  if (inBlockComment) {
    errors.push(`[Lexical Error] Line ${blockCommentStart}: Unclosed multi-line comment (/*).`);
  }
  if (braceStack.length > 0) {
    for (let b = braceStack.length - 1; b >= 0; b--) {
      const unclosed = braceStack[b];
      errors.push(`[Syntax Error] Line ${unclosed.line}: Unclosed '${unclosed.context}' block (opening '{' has no matching '}').`);
    }
  }

  return errors;
}