# UCM General – Transcript Player

A simple UI for visualizing multi-speaker transcripts with timing, speaker cards, a timeline, and an optional vector graph. If your JSON doesn’t include timings, use the included Python script to estimate them before loading into the UI.

---

## Notes

- The JSON must follow the format of having:

  ```json
  {
    "speaker": "Alice",
    "startTime": 0,
    "endTime": 5,
    "content": "Hello everyone, welcome to our story.",
    "aggregated_eplk": { "ethos": 0.7, "pathos": 0.5, "logos": 0.6, "kairos": 0.8 },
    "stateful_analysis": {
      "stateful_demographics": { "age": "30", "role": "Host" },
      "stateful_psychographics": { "interests": "Storytelling" },
      "stateful_environment": { "location": "Studio" },
      "stateful_mental_metabolism": { "focus": "High" }
    }
  }
