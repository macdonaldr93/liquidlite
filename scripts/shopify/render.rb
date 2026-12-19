# Renders golden cases with Shopify's liquid gem in strict mode. Reads a JSON
# array of {id, template, variables} on stdin and writes {id => result} to the
# file named by the first argument, so stray gem output on stdout can't
# corrupt the results.
require 'json'
require 'liquid'

TAGS = { '$bigint' => /\A-?\d+\z/, '$float' => /\A-?\d+\.\d+\z/ }.freeze

# Same rules as decodeValue in cases.mjs: a tag is an object's only key, and
# its value is a string matching the tag's pattern.
def decode(value)
  case value
  when Hash
    tag = TAGS.keys.find { |key| value.key?(key) }
    return value.transform_values { |v| decode(v) } if tag.nil?

    raw = value[tag]
    unless value.size == 1 && raw.is_a?(String) && raw.match?(TAGS[tag])
      raise ArgumentError, "Bad #{tag} value: #{JSON.generate(value)}"
    end

    tag == '$bigint' ? Integer(raw, 10) : Float(raw)
  when Array then value.map { |v| decode(v) }
  else value
  end
end

# Only parsing and rendering are rescued: anything they raise, Liquid error or
# not (FloatDomainError, say), is Shopify's real behaviour and gets recorded.
def render(source, variables)
  template = Liquid::Template.parse(source, error_mode: :strict)
  output = template.render!(variables, strict_filters: true)
  # Bytes that aren't UTF-8, as base64_decode can make, can't go into JSON.
  # They're kept apart, scrubbed, so nothing mistakes them for text.
  text = output.dup.force_encoding(Encoding::UTF_8)
  text.valid_encoding? ? { 'output' => output } : { 'invalid_utf8' => text.scrub }
rescue StandardError => e
  { 'error' => e.class.name }
end

output_path = ARGV.fetch(0)
results = JSON.parse($stdin.read).to_h do |test_case|
  [test_case.fetch('id'), render(test_case.fetch('template'), decode(test_case['variables'] || {}))]
end
File.write(output_path, JSON.generate(results))
