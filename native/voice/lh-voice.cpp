// lh-voice: the story voice. Reads one JSON line per request on stdin, writes one JSON line per
// answer on stdout, in order. Protocol: .agent/missions/stories/MISSION.md, "Voice helper protocol".
//
//   lh-voice --models <models dir>
//
// The libraries (libpocket_tts, libaudiocpp) sit next to this program. <models dir> is flat: the
// five speech models, michael.kv and the word aligner (mms-forced-aligner-q4_k.gguf).
// "confidence" is the aligner's log-probability for the word: 0 is sure, more negative is worse
// (normal words: median -0.01, 5th percentile -0.2). Words with nothing to align get 0.
// Stdout carries protocol lines and nothing else: the real stdout is moved to a private
// descriptor and fd 1 is pointed at stderr, so a library that prints cannot break the protocol.
#include <dlfcn.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

#include "audiocpp.h"

#ifdef __APPLE__
#define LIB_EXT ".dylib"
#else
#define LIB_EXT ".so"
#endif

static const int kRate = 24000;
static FILE* out;

// ---- JSON: flat objects whose values are strings or arrays of strings (anything else is skipped) ----

struct Val {
	bool isString = false, isList = false;
	std::string str;
	std::vector<std::string> list;
};
using Obj = std::map<std::string, Val>;

struct Parser {
	const std::string& s;
	size_t i = 0;
	explicit Parser(const std::string& text) : s(text) {}
	[[noreturn]] void fail(const char* why) { throw std::runtime_error(std::string("bad request line: ") + why); }
	void ws() { while (i < s.size() && strchr(" \t\r\n", s[i])) i++; }
	bool eat(char c) { ws(); if (i < s.size() && s[i] == c) { i++; return true; } return false; }
	static void utf8(std::string& o, unsigned c) {
		if (c < 0x80) o += (char)c;
		else if (c < 0x800) { o += (char)(0xC0 | c >> 6); o += (char)(0x80 | (c & 63)); }
		else if (c < 0x10000) { o += (char)(0xE0 | c >> 12); o += (char)(0x80 | (c >> 6 & 63)); o += (char)(0x80 | (c & 63)); }
		else { o += (char)(0xF0 | c >> 18); o += (char)(0x80 | (c >> 12 & 63)); o += (char)(0x80 | (c >> 6 & 63)); o += (char)(0x80 | (c & 63)); }
	}
	unsigned hex4() {
		if (i + 4 > s.size()) fail("short \\u escape");
		unsigned v = 0;
		for (int k = 0; k < 4; k++) {
			char c = s[i++];
			v = v * 16 + (c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : (fail("bad \\u escape"), 0));
		}
		return v;
	}
	std::string str() {
		if (!eat('"')) fail("expected a string");
		std::string o;
		while (i < s.size() && s[i] != '"') {
			char c = s[i++];
			if (c != '\\') { o += c; continue; }
			if (i >= s.size()) fail("cut escape");
			c = s[i++];
			switch (c) {
				case 'n': o += '\n'; break;
				case 't': o += '\t'; break;
				case 'r': o += '\r'; break;
				case 'b': o += '\b'; break;
				case 'f': o += '\f'; break;
				case 'u': {
					unsigned u = hex4();
					if (u >= 0xD800 && u < 0xDC00 && i + 1 < s.size() && s[i] == '\\' && s[i + 1] == 'u') {
						i += 2;
						unsigned lo = hex4();
						u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00);
					}
					utf8(o, u);
					break;
				}
				default: o += c;
			}
		}
		if (i >= s.size()) fail("unterminated string");
		i++;
		return o;
	}
	void skip(int depth = 0) {
		if (depth > 32) fail("too deep");
		ws();
		if (i >= s.size()) fail("missing value");
		if (s[i] == '"') { str(); return; }
		if (s[i] == '{' || s[i] == '[') {
			char close = s[i++] == '{' ? '}' : ']';
			if (eat(close)) return;
			do {
				if (close == '}') { str(); if (!eat(':')) fail("expected ':'"); }
				skip(depth + 1);
			} while (eat(','));
			if (!eat(close)) fail("unclosed value");
			return;
		}
		size_t from = i;
		while (i < s.size() && !strchr(",}] \t\r\n", s[i])) i++;
		if (i == from) fail("bad value");
	}
	Obj object() {
		Obj o;
		if (!eat('{')) fail("expected an object");
		if (eat('}')) return o;
		do {
			std::string key = str();
			if (!eat(':')) fail("expected ':'");
			ws();
			Val v;
			if (i < s.size() && s[i] == '"') { v.isString = true; v.str = str(); }
			else if (i < s.size() && s[i] == '[') {
				i++;
				v.isList = true;
				if (!eat(']')) {
					do v.list.push_back(str()); while (eat(','));
					if (!eat(']')) fail("unclosed list");
				}
			} else skip();
			o[key] = std::move(v);
		} while (eat(','));
		if (!eat('}')) fail("unclosed object");
		return o;
	}
};

static std::string quote(const std::string& s) {
	std::string o = "\"";
	for (unsigned char c : s) {
		if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
		else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
		else o += (char)c;
	}
	return o + "\"";
}

static void send(const std::string& line) {
	fputs(line.c_str(), out);
	fputc('\n', out);
	fflush(out);
}

// ---- the speech engine (pocket-reader's libpocket_tts) ----

struct Speech {
	void* lib = nullptr;
	void* h = nullptr;
	void* (*create)(const char*, const char*, const char*, const char*, float, int, int);
	double (*warmup)(void*);
	void (*destroy)(void*);
	void* (*start)(void*, const char*, const char*);
	int (*read)(void*, float**, int*);
	void (*end)(void*);
	void (*freeAudio)(float*);

	template <class T> void sym(T& f, const char* name) {
		f = reinterpret_cast<T>(dlsym(lib, name));
		if (!f) throw std::runtime_error(std::string("libpocket_tts has no ") + name);
	}
	void open(const std::string& dir, const std::string& models) {
		std::string path = dir + "/libpocket_tts" LIB_EXT;
		lib = dlopen(path.c_str(), RTLD_NOW);
		if (!lib) throw std::runtime_error(std::string("cannot load ") + path + ": " + dlerror());
		sym(create, "ptt_create"); sym(warmup, "ptt_warmup"); sym(destroy, "ptt_destroy");
		sym(start, "ptt_stream_start"); sym(read, "ptt_stream_read"); sym(end, "ptt_stream_end"); sym(freeAudio, "ptt_free_audio");
		// "mixed" precision, temperature 0.3: what english_2026-10 is made for.
		h = create(models.c_str(), models.c_str(), (models + "/tokenizer.model").c_str(), "mixed", 0.3f, 1, 0);
		if (!h) throw std::runtime_error("the speech engine did not start (models missing?)");
		warmup(h);
	}
	std::vector<float> say(const std::string& text) {
		std::vector<float> samples;
		void* s = start(h, text.c_str(), "michael");
		if (!s) throw std::runtime_error("the speech engine refused the text");
		int rc;
		for (;;) {
			float* chunk = nullptr;
			int n = 0;
			rc = read(s, &chunk, &n);
			if (rc != 1) break;
			if (chunk) { samples.insert(samples.end(), chunk, chunk + n); freeAudio(chunk); }
		}
		end(s);
		if (rc < 0) throw std::runtime_error("the speech engine failed while speaking");
		return samples;
	}
};

// ---- the word aligner (audio.cpp's libaudiocpp with the MMS forced aligner) ----

struct Aligner {
	void* lib = nullptr;
	audiocpp_registry* reg = nullptr;
	audiocpp_model* model = nullptr;
	audiocpp_session* session = nullptr;

#define FN(ret, name, args) ret (*name) args = nullptr;
	FN(const char*, last_error, ())
	FN(audiocpp_status, registry_create, (const char*, audiocpp_registry**))
	FN(audiocpp_status, model_load, (audiocpp_registry*, const char*, const audiocpp_model_config*, const audiocpp_options*, audiocpp_model**))
	FN(audiocpp_status, session_create, (const audiocpp_model*, const char*, const char*, const audiocpp_backend_config*, const audiocpp_options*, audiocpp_session**))
	FN(audiocpp_status, session_run, (audiocpp_session*, const audiocpp_request*, audiocpp_result**))
	FN(audiocpp_request*, request_create, ())
	FN(audiocpp_status, request_set_text, (audiocpp_request*, const char*, const char*))
	FN(audiocpp_status, request_set_option, (audiocpp_request*, const char*, const char*))
	FN(audiocpp_status, request_set_audio, (audiocpp_request*, const float*, size_t, int, int))
	FN(size_t, result_word_count, (const audiocpp_result*))
	FN(audiocpp_status, result_word, (const audiocpp_result*, size_t, const char**, int64_t*, int64_t*, float*))
	FN(void, request_free, (audiocpp_request*))
	FN(void, result_free, (audiocpp_result*))
	FN(void, session_free, (audiocpp_session*))
	FN(void, model_free, (audiocpp_model*))
	FN(void, registry_free, (audiocpp_registry*))
#undef FN

	template <class T> void sym(T& f, const char* name) {
		f = reinterpret_cast<T>(dlsym(lib, (std::string("audiocpp_") + name).c_str()));
		if (!f) throw std::runtime_error(std::string("libaudiocpp has no audiocpp_") + name);
	}
	void check(int status) {
		if (status != 0) throw std::runtime_error(std::string("aligner: ") + last_error());
	}
	bool loaded() const { return session != nullptr; }

	void open(const std::string& dir, const std::string& modelFile) {
		close();
		if (access(modelFile.c_str(), R_OK) != 0) throw std::runtime_error("aligner model not found: " + modelFile);
		if (!lib) {
			std::string path = dir + "/libaudiocpp" LIB_EXT;
			lib = dlopen(path.c_str(), RTLD_NOW);
			if (!lib) throw std::runtime_error(std::string("cannot load ") + path + ": " + dlerror());
		}
		sym(last_error, "last_error"); sym(registry_create, "registry_create"); sym(model_load, "model_load");
		sym(session_create, "session_create"); sym(session_run, "session_run"); sym(request_create, "request_create");
		sym(request_set_text, "request_set_text"); sym(request_set_option, "request_set_option"); sym(request_set_audio, "request_set_audio");
		sym(result_word_count, "result_word_count"); sym(result_word, "result_word"); sym(request_free, "request_free");
		sym(result_free, "result_free"); sym(session_free, "session_free"); sym(model_free, "model_free"); sym(registry_free, "registry_free");
		try {
			check(registry_create(nullptr, &reg));
			check(model_load(reg, modelFile.c_str(), nullptr, nullptr, &model));
			auto tryBackend = [&](const char* name) {
				audiocpp_backend_config cfg{name, 0, 4};
				return session_create(model, "align", "offline", &cfg, nullptr, &session);
			};
#ifdef __APPLE__
			if (tryBackend("metal") != 0) check(tryBackend("cpu"));
#else
			check(tryBackend("cpu"));
#endif
			// The first run prepares the GPU code; do it now, not during the first story.
			std::vector<float> quiet(kRate, 0.f);
			std::vector<std::string> one{"a"};
			try { align(quiet, one); } catch (...) {}
		} catch (...) {
			close();
			throw;
		}
	}

	// Lowercase a-z and apostrophes only: what "pre_romanized" expects. Curly apostrophes count.
	static std::string spell(const std::string& w) {
		std::string o;
		for (size_t i = 0; i < w.size(); i++) {
			unsigned char c = w[i];
			if (c >= 'A' && c <= 'Z') o += (char)(c | 32);
			else if ((c >= 'a' && c <= 'z') || c == '\'') o += (char)c;
			else if (c == 0xE2 && i + 2 < w.size() && (unsigned char)w[i + 1] == 0x80 && ((unsigned char)w[i + 2] == 0x99 || (unsigned char)w[i + 2] == 0x98)) { o += '\''; i += 2; }
		}
		return o;
	}

	struct Span { double start, end; float confidence; };
	// One span per input word. A word with nothing to align (a dash) gets an empty span
	// where the previous word ended, with confidence 0 (the best score).
	std::vector<Span> align(const std::vector<float>& samples, const std::vector<std::string>& words) {
		std::vector<std::string> said;
		std::vector<size_t> at;
		for (size_t i = 0; i < words.size(); i++) {
			std::string w = spell(words[i]);
			if (!w.empty()) { said.push_back(w); at.push_back(i); }
		}
		std::vector<Span> spans(words.size(), Span{0, 0, 0});
		if (said.empty()) return spans;
		std::string text;
		for (auto& w : said) text += (text.empty() ? "" : " ") + w;
		audiocpp_request* req = request_create();
		if (!req) throw std::runtime_error("aligner: no request");
		audiocpp_result* res = nullptr;
		try {
			check(request_set_text(req, text.c_str(), "eng"));
			check(request_set_option(req, "text_normalization", "pre_romanized"));
			check(request_set_audio(req, samples.data(), samples.size(), kRate, 1));
			check(session_run(session, req, &res));
			size_t n = result_word_count(res);
			if (n != said.size()) throw std::runtime_error("aligner: " + std::to_string(n) + " times for " + std::to_string(said.size()) + " words");
			double last = 0;
			for (size_t k = 0, w = 0; k < words.size(); k++) {
				if (w < at.size() && at[w] == k) {
					int64_t a = 0, b = 0;
					float conf = 0;
					check(result_word(res, w, nullptr, &a, &b, &conf));
					spans[k] = Span{(double)a / kRate, (double)std::max(a, b) / kRate, conf};
					last = spans[k].end;
					w++;
				} else spans[k] = Span{last, last, 0};
			}
		} catch (...) {
			if (res) result_free(res);
			request_free(req);
			throw;
		}
		result_free(res);
		request_free(req);
		return spans;
	}

	// The library aborts in its exit handler while GPU memory is in use, so free it all before exit.
	void close() {
		if (!lib) return;
		if (session) session_free(session);
		if (model) model_free(model);
		if (reg) registry_free(reg);
		session = nullptr; model = nullptr; reg = nullptr;
	}
};

// ---- WAV: 24 kHz mono 16-bit ----

static void writeWav(const std::string& file, const std::vector<float>& samples) {
	std::string tmp = file + ".part";
	FILE* f = fopen(tmp.c_str(), "wb");
	if (!f) throw std::runtime_error("cannot write " + file);
	uint32_t bytes = (uint32_t)(samples.size() * 2);
	auto u32 = [&](uint32_t x) { fwrite(&x, 4, 1, f); };
	auto u16 = [&](uint16_t x) { fwrite(&x, 2, 1, f); };
	fwrite("RIFF", 1, 4, f); u32(36 + bytes); fwrite("WAVEfmt ", 1, 8, f);
	u32(16); u16(1); u16(1); u32(kRate); u32(kRate * 2); u16(2); u16(16);
	fwrite("data", 1, 4, f); u32(bytes);
	std::vector<int16_t> pcm(samples.size());
	for (size_t i = 0; i < samples.size(); i++) {
		float x = std::isfinite(samples[i]) ? samples[i] : 0.f;
		pcm[i] = (int16_t)std::lrintf(std::fmax(-1.f, std::fmin(1.f, x)) * 32767.f);
	}
	bool ok = fwrite(pcm.data(), 2, pcm.size(), f) == pcm.size();
	ok = fclose(f) == 0 && ok;
	if (!ok || rename(tmp.c_str(), file.c_str()) != 0) { remove(tmp.c_str()); throw std::runtime_error("cannot write " + file); }
}

static std::string programDir() {
	char buf[4096] = {0};
#ifdef __APPLE__
	uint32_t n = sizeof buf;
	if (_NSGetExecutablePath(buf, &n) != 0) return ".";
#else
	if (readlink("/proc/self/exe", buf, sizeof buf - 1) <= 0) return ".";
#endif
	char real[4096];
	std::string path = realpath(buf, real) ? real : buf;
	return path.substr(0, path.rfind('/'));
}

int main(int argc, char** argv) {
	std::string models, dir = programDir();
	if (argc != 3 || strcmp(argv[1], "--models")) { fprintf(stderr, "usage: lh-voice --models <models dir>\n"); return 2; }
	models = argv[2];

	out = fdopen(dup(1), "w");
	dup2(2, 1);

	Speech speech;
	Aligner aligner;
	try {
		speech.open(dir, models);
	} catch (const std::exception& e) {
		fprintf(stderr, "lh-voice: %s\n", e.what());
		return 1;
	}
	// Without the aligner the voice still speaks; every answer then has "words": null.
	try { aligner.open(dir, models + "/mms-forced-aligner-q4_k.gguf"); }
	catch (const std::exception& e) { fprintf(stderr, "lh-voice: %s\n", e.what()); }
	send("{\"ready\":true}");

	std::string line;
	int c;
	for (bool more = true; more;) {
		line.clear();
		while ((c = getchar()) != EOF && c != '\n') line += (char)c;
		if (c == EOF) more = false;
		if (line.find_first_not_of(" \t\r") == std::string::npos) continue;
		std::string id;
		try {
			Parser p(line);
			Obj req = p.object();
			p.ws();
			if (p.i != line.size()) p.fail("text after the object");
			if (req.count("id") && req["id"].isString) id = req["id"].str;
			std::string idField = req.count("id") && req["id"].isString ? "\"id\":" + quote(id) + "," : "";

			if (!req.count("words") || !req["words"].isList || req["words"].list.empty()) throw std::runtime_error("\"words\" must be a non-empty list of strings");
			if (!req.count("file") || !req["file"].isString || req["file"].str.empty()) throw std::runtime_error("\"file\" must be a path");
			const auto& words = req["words"].list;
			std::string text;
			for (auto& w : words) text += (text.empty() ? "" : " ") + w;
			std::vector<float> samples = speech.say(text);
			if (samples.empty()) throw std::runtime_error("the voice made no sound");
			writeWav(req["file"].str, samples);
			char num[64];
			snprintf(num, sizeof num, "%.3f", (double)samples.size() / kRate);
			std::string reply = "{" + idField + "\"seconds\":" + num + ",\"words\":";
			if (!aligner.loaded()) reply += "null";
			else {
				// A failed alignment must not lose the audio: the answer says the words are unknown.
				try {
					auto spans = aligner.align(samples, words);
					reply += "[";
					for (size_t i = 0; i < spans.size(); i++) {
						char b[128];
						snprintf(b, sizeof b, "%s{\"start\":%.3f,\"end\":%.3f,\"confidence\":%.4f}", i ? "," : "", spans[i].start, spans[i].end, (double)spans[i].confidence);
						reply += b;
					}
					reply += "]";
				} catch (const std::exception& e) {
					fprintf(stderr, "lh-voice: %s\n", e.what());
					reply += "null";
				}
			}
			send(reply + "}");
		} catch (const std::exception& e) {
			send("{" + (id.empty() ? "" : "\"id\":" + quote(id) + ",") + "\"error\":" + quote(e.what()) + "}");
		}
	}
	aligner.close();
	speech.destroy(speech.h);
	fflush(out);
	_exit(0);
}
