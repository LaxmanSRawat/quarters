# Model responses for the report tests

`kitchen-response.json` is written by hand in the exact shape of a Messages API response
(`claude-sonnet-5-5`, structured output in the text block), so the tests and the local
report server run without calling the model. Replace it with a real response, saved from
the first approved live run, when there is one.
