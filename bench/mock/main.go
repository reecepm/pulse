package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
)

type obj = map[string]any

type asked struct {
	tools, schema, lastIsUser bool
	calls, results            []string
	states                    []string
	bad                       string
}

type call struct{ id, name, args string }

type said struct {
	state, thought, text string
	calls                []call
}

func str(v any) string { s, _ := v.(string); return s }
func list(v any) []any { l, _ := v.([]any); return l }
func dict(v any) obj   { m, _ := v.(obj); return m }

func (a *asked) isObject(v any, what string) {
	if _, ok := v.(obj); !ok {
		a.bad = what + " must be an object"
	}
}

func (a *asked) isJSON(v any, what string) {
	var m obj
	if json.Unmarshal([]byte(str(v)), &m) != nil {
		a.bad = what + " must be the text of a JSON object"
	}
}

func anthropic(b obj) (a asked) {
	a.tools, a.schema = b["tools"] != nil, dict(b["output_config"])["format"] != nil
	if b["max_tokens"] == nil {
		a.bad = "max_tokens is required"
	}
	for _, m := range list(b["messages"]) {
		a.lastIsUser = false
		for _, p := range list(dict(m)["content"]) {
			switch p := dict(p); str(p["type"]) {
			case "text":
				a.lastIsUser = str(dict(m)["role"]) == "user"
			case "thinking":
				a.states = append(a.states, str(p["signature"]))
			case "tool_use":
				a.isObject(p["input"], "input")
				a.calls = append(a.calls, str(p["id"]))
			case "tool_result":
				a.results = append(a.results, str(p["tool_use_id"]))
			}
		}
	}
	return
}

func openai(b obj) (a asked) {
	a.tools, a.schema = b["tools"] != nil, b["text"] != nil
	if b["store"] != false || len(list(b["include"])) == 0 {
		a.bad = "without store, encrypted reasoning must be asked for"
	}
	for _, i := range list(b["input"]) {
		p := dict(i)
		a.lastIsUser = str(p["role"]) == "user"
		switch str(p["type"]) {
		case "reasoning":
			if p["summary"] == nil {
				a.bad = "summary is required"
			}
			a.states = append(a.states, str(p["encrypted_content"]))
		case "function_call":
			a.isJSON(p["arguments"], "arguments")
			a.calls = append(a.calls, str(p["call_id"]))
		case "function_call_output":
			a.results = append(a.results, str(p["call_id"]))
		}
	}
	return
}

func gemini(b obj) (a asked) {
	a.tools, a.schema = b["tools"] != nil, b["response_format"] != nil
	for _, i := range list(b["input"]) {
		p := dict(i)
		a.lastIsUser = str(p["type"]) == "user_input"
		switch str(p["type"]) {
		case "thought":
			a.states = append(a.states, str(p["signature"]))
		case "function_call":
			a.isObject(p["arguments"], "arguments")
			a.calls = append(a.calls, str(p["id"]))
		case "function_result":
			if str(p["name"]) == "" || len(list(p["result"])) == 0 {
				a.bad = "a function_result needs name and result"
			}
			a.results = append(a.results, str(p["call_id"]))
		}
	}
	return
}

func chat(b obj) (a asked) {
	a.tools = b["tools"] != nil
	a.schema = b["response_format"] != nil
	for _, i := range list(b["messages"]) {
		m := dict(i)
		a.lastIsUser = str(m["role"]) == "user"
		if strings.Contains(str(m["content"]), "JSON Schema:") {
			a.schema = true
		}
		for _, d := range list(m["reasoning_details"]) {
			a.states = append(a.states, str(dict(d)["signature"]))
		}
		for _, name := range []string{"reasoning_content", "reasoning"} {
			if s := str(m[name]); s != "" {
				a.states = append(a.states, s)
			}
		}
		if pieces := list(m["content"]); len(pieces) > 0 && str(dict(pieces[0])["type"]) == "thinking" {
			a.states = append(a.states, str(dict(list(dict(pieces[0])["thinking"])[0])["text"]))
		}
		for _, c := range list(m["tool_calls"]) {
			a.isJSON(dict(dict(c)["function"])["arguments"], "arguments")
			a.calls = append(a.calls, str(dict(c)["id"]))
		}
		if str(m["role"]) == "tool" {
			a.results = append(a.results, str(m["tool_call_id"]))
		}
	}
	return
}

func next(a asked) (said, string) {
	if a.bad != "" {
		return said{}, a.bad
	}
	if strings.Join(a.calls, ",") != strings.Join(a.results, ",") {
		return said{}, fmt.Sprintf("calls %v have results %v", a.calls, a.results)
	}
	want := map[int]int{0: 0, 2: 1, 3: 2}[len(a.calls)]
	if len(a.states) != want {
		return said{}, fmt.Sprintf("%d pieces of reasoning came back, not %d", len(a.states), want)
	}
	for i, s := range a.states {
		if s != fmt.Sprintf("state-%d", i+1) {
			return said{}, "the reasoning came back changed: " + s
		}
	}
	switch {
	case a.schema:
		return said{text: `{"name":"Paris","capital":true}`}, ""
	case !a.tools:
		return said{text: "ready"}, ""
	case len(a.calls) == 0:
		return said{state: "state-1", calls: []call{{"callAda01", "secret_number", `{"owner":"Ada"}`}, {"callGrc02", "secret_number", `{"owner":"Grace"}`}}}, ""
	case len(a.calls) == 2:
		return said{state: "state-2", calls: []call{{"callSvn03", "secret_number", `{"owner":"seven"}`}}}, ""
	case !a.lastIsUser:
		return said{text: "The last number is 90125."}, ""
	default:
		return said{text: "3 and 4."}, ""
	}
}

func halves(s string) []string { return []string{s[:len(s)/2], s[len(s)/2:]} }

func sayAnthropic(s said) (out []obj) {
	n, stop := 0, "end_turn"
	block := func(b obj, deltas ...obj) {
		out = append(out, obj{"type": "content_block_start", "index": n, "content_block": b})
		for _, d := range deltas {
			out = append(out, obj{"type": "content_block_delta", "index": n, "delta": d})
		}
		out = append(out, obj{"type": "content_block_stop", "index": n})
		n++
	}
	out = append(out, obj{"type": "message_start", "message": obj{"usage": obj{"input_tokens": 50, "output_tokens": 1}}})
	if s.state != "" {
		block(obj{"type": "thinking", "thinking": "", "signature": ""}, obj{"type": "signature_delta", "signature": s.state})
	}
	if s.text != "" {
		h := halves(s.text)
		block(obj{"type": "text", "text": ""}, obj{"type": "text_delta", "text": h[0]}, obj{"type": "text_delta", "text": h[1]})
	}
	for _, c := range s.calls {
		h := halves(c.args)
		stop = "tool_use"
		block(obj{"type": "tool_use", "id": c.id, "name": c.name, "input": obj{}}, obj{"type": "input_json_delta", "partial_json": h[0]}, obj{"type": "input_json_delta", "partial_json": h[1]})
	}
	return append(out, obj{"type": "message_delta", "delta": obj{"stop_reason": stop}, "usage": obj{"output_tokens": 20}}, obj{"type": "message_stop"})
}

func sayOpenAI(s said) (out []obj) {
	n := 0
	item := func(open, done obj, delta string, text string) {
		out = append(out, obj{"type": "response.output_item.added", "output_index": n, "item": open})
		if text != "" {
			for _, h := range halves(text) {
				out = append(out, obj{"type": delta, "output_index": n, "delta": h})
			}
		}
		out = append(out, obj{"type": "response.output_item.done", "output_index": n, "item": done})
		n++
	}
	if s.state != "" {
		item(obj{"type": "reasoning", "id": "rs_1", "summary": []any{}}, obj{"type": "reasoning", "id": "rs_1", "summary": []any{}, "encrypted_content": s.state}, "", "")
	}
	if s.text != "" {
		item(obj{"type": "message", "id": "msg_1", "content": []any{}}, obj{"type": "message", "id": "msg_1", "content": []any{obj{"type": "output_text", "text": s.text}}}, "response.output_text.delta", s.text)
	}
	for _, c := range s.calls {
		item(obj{"type": "function_call", "call_id": c.id, "name": c.name, "arguments": ""}, obj{"type": "function_call", "call_id": c.id, "name": c.name, "arguments": c.args}, "response.function_call_arguments.delta", c.args)
	}
	return append(out, obj{"type": "response.completed", "response": obj{"status": "completed", "usage": obj{"input_tokens": 50, "output_tokens": 20}}})
}

func sayGemini(s said) (out []obj) {
	n, status := 0, "completed"
	step := func(open obj, deltas ...obj) {
		out = append(out, obj{"event_type": "step.start", "index": n, "step": open})
		for _, d := range deltas {
			out = append(out, obj{"event_type": "step.delta", "index": n, "delta": d})
		}
		out = append(out, obj{"event_type": "step.stop", "index": n})
		n++
	}
	if s.state != "" {
		step(obj{"type": "thought"}, obj{"type": "thought_signature", "signature": s.state})
	}
	if s.text != "" {
		h := halves(s.text)
		step(obj{"type": "model_output"}, obj{"type": "text", "text": h[0]}, obj{"type": "text", "text": h[1]})
	}
	for _, c := range s.calls {
		status = "requires_action"
		step(obj{"type": "function_call", "id": c.id, "name": c.name, "arguments": obj{}}, obj{"type": "arguments_delta", "arguments": c.args})
	}
	return append(out, obj{"event_type": "interaction.completed", "interaction": obj{"status": status, "usage": obj{"total_input_tokens": 50, "total_output_tokens": 20}}})
}

func sayChat(host string, s said) (out []obj) {
	why := "stop"
	piece := func(d obj) { out = append(out, obj{"choices": []any{obj{"index": 0, "delta": d}}}) }
	if s.state != "" {
		switch host {
		case "openrouter":
			piece(obj{"reasoning_details": []any{obj{"type": "reasoning.text", "text": "Hm", "format": "anthropic-claude-v1", "index": 0}}})
			piece(obj{"reasoning_details": []any{obj{"type": "reasoning.text", "signature": s.state, "format": "anthropic-claude-v1", "index": 0}}})
		case "mistral":
			piece(obj{"content": []any{obj{"type": "thinking", "thinking": []any{obj{"type": "text", "text": s.state}}}}})
		case "deepseek", "fireworks":
			piece(obj{"reasoning_content": s.state})
		default:
			piece(obj{"reasoning": s.state})
		}
	}
	if s.text != "" {
		for _, h := range halves(s.text) {
			piece(obj{"content": h})
		}
	}
	for i, c := range s.calls {
		h := halves(c.args)
		why = "tool_calls"
		piece(obj{"tool_calls": []any{obj{"index": i, "id": c.id, "type": "function", "function": obj{"name": c.name, "arguments": h[0]}}}})
		piece(obj{"tool_calls": []any{obj{"index": i, "function": obj{"arguments": h[1]}}}})
	}
	out = append(out, obj{"choices": []any{obj{"index": 0, "delta": obj{}, "finish_reason": why}}})
	return append(out, obj{"choices": []any{}, "usage": obj{"prompt_tokens": 50, "completion_tokens": 20}})
}

func main() {
	http.HandleFunc("POST /{host}/{path...}", func(w http.ResponseWriter, r *http.Request) {
		var body obj
		raw, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(raw, &body); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		host := r.PathValue("host")
		header, value := "Authorization", "Bearer mock"
		read, say := chat, func(s said) []obj { return sayChat(host, s) }
		switch r.PathValue("path") {
		case "v1/messages":
			header, value, read, say = "X-Api-Key", "mock", anthropic, sayAnthropic
		case "responses":
			read, say = openai, sayOpenAI
		case "interactions":
			header, value, read, say = "X-Goog-Api-Key", "mock", gemini, sayGemini
		}
		if r.Header.Get(header) != value {
			http.Error(w, `{"error":{"type":"authentication_error","message":"wrong key"}}`, 401)
			return
		}
		reply, bad := next(read(body))
		if bad != "" {
			w.WriteHeader(400)
			json.NewEncoder(w).Encode(obj{"error": obj{"type": "invalid_request_error", "message": bad}})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, e := range say(reply) {
			line, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", line)
		}
		if r.PathValue("path") == "chat/completions" {
			fmt.Fprint(w, "data: [DONE]\n\n")
		}
	})
	log.Fatal(http.ListenAndServe(os.Args[1], nil))
}
