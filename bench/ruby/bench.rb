require 'json'
require 'liquid'

# ruby or c; run.mjs passes it.
MODE = ARGV.fetch(0)
if MODE == 'c'
  require 'liquid/c'
  # liquid 5.14 calls parse_expression with a safe: keyword that liquid-c
  # 4.2.0's override doesn't take. This is that override with the keyword
  # added; without it every parse raises ArgumentError.
  Liquid::ParseContext.class_eval do
    def parse_expression(markup, safe: false)
      if liquid_c_nodes_disabled?
        Liquid::Expression.parse(markup)
      else
        Liquid::C::Expression.lax_parse(markup)
      end
    end
  end
  raise 'liquid-c is not enabled' unless Liquid::C.enabled
end

FIXTURES = %w[card listing page document].freeze
DIR = File.expand_path('../fixtures', __dir__)

def parse(source) = Liquid::Template.parse(source, error_mode: :strict)

def calls_per_second(warmup: 1, time: 3)
  clock = -> { Process.clock_gettime(Process::CLOCK_MONOTONIC) }
  start = clock.call
  yield while clock.call - start < warmup
  calls = 0
  start = clock.call
  while (elapsed = clock.call - start) < time
    yield
    calls += 1
  end
  calls / elapsed
end

results = FIXTURES.to_h do |name|
  source = File.read(File.join(DIR, "#{name}.liquid"))
  variables = JSON.parse(File.read(File.join(DIR, "#{name}.json")))
  expected = File.read(File.join(DIR, "#{name}.shopify.html"))
  template = parse(source)
  if MODE == 'c' && !template.root.body.is_a?(Liquid::C::BlockBody)
    raise "#{name} was not compiled by liquid-c"
  end
  unless template.render!(variables, strict_filters: true) == expected
    raise "#{name} printed something other than the recorded output"
  end

  [name, {
    'compiled' => calls_per_second { template.render!(variables, strict_filters: true) },
    'cold' => calls_per_second { parse(source).render!(variables, strict_filters: true) },
  }]
end
# Read by run.mjs: {fixture => {compiled => calls/s, cold => calls/s}}.
puts JSON.generate(results)
