package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"time"
)

type out struct{ w http.ResponseWriter }

func (o out) send(kind, rest string) {
	fmt.Fprintf(o.w, "event: %s\ndata: {\"type\":%q%s}\n\n", kind, kind, rest)
	o.w.(http.Flusher).Flush()
}

func begin(w http.ResponseWriter) out {
	w.Header().Set("content-type", "text/event-stream; charset=utf-8")
	o := out{w}
	o.send("message_start", `,"message":{"id":"m","type":"message","role":"assistant","model":"m","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":1}}`)
	return o
}

func (o out) end(why string) {
	o.send("message_delta", fmt.Sprintf(`,"delta":{"stop_reason":%q,"stop_sequence":null},"usage":{"output_tokens":5}`, why))
	o.send("message_stop", "")
}

func (o out) text(n int, gap time.Duration) {
	o.send("content_block_start", `,"index":0,"content_block":{"type":"text","text":""}`)
	for range n {
		time.Sleep(gap)
		o.send("content_block_delta", `,"index":0,"delta":{"type":"text_delta","text":"A few words "}`)
	}
	o.send("content_block_stop", `,"index":0`)
	o.end("end_turn")
}

func number(r *http.Request, name string) int { n, _ := strconv.Atoi(r.PathValue(name)); return n }

func main() {
	http.HandleFunc("POST /text/{n}/{ms}/{rest...}", func(w http.ResponseWriter, r *http.Request) {
		begin(w).text(number(r, "n"), time.Duration(number(r, "ms"))*time.Millisecond)
	})
	http.HandleFunc("POST /agent/{ms}/{rest...}", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Messages []struct{ Role string } }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		step := 0
		for _, m := range req.Messages {
			if m.Role == "assistant" {
				step++
			}
		}
		o, gap := begin(w), time.Duration(number(r, "ms"))*time.Millisecond
		if step == 3 {
			o.text(1, gap)
			return
		}
		for i := range 3 {
			o.send("content_block_start", fmt.Sprintf(`,"index":%d,"content_block":{"type":"tool_use","id":"c%d_%d","name":"look","input":{}}`, i, step, i))
			for j := range 10 {
				time.Sleep(gap)
				piece := strconv.Itoa(i)
				if j == 0 {
					piece = `{"page":"`
				} else if j == 9 {
					piece = `"}`
				}
				o.send("content_block_delta", fmt.Sprintf(`,"index":%d,"delta":{"type":"input_json_delta","partial_json":%q}`, i, piece))
			}
			o.send("content_block_stop", fmt.Sprintf(`,"index":%d`, i))
		}
		o.end("tool_use")
	})
	log.Fatal(http.ListenAndServe(os.Args[1], nil))
}
