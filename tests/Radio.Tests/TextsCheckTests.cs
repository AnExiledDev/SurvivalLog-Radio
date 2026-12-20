using System.Linq;
using ExiledToolkit.Kit;
using Xunit;

namespace Radio.Tests;

public class TextsCheckTests
{
    [Fact]
    public void Every_line_has_both_languages_and_matching_slots()
    {
        var texts = typeof(TextsCheckTests).Assembly.GetTypes()
            .Where(type => type.IsAbstract && type.IsSealed && !type.IsNested && type.Name.EndsWith("Texts") && type.Namespace is { } space && space.EndsWith(".Core") && !space.StartsWith("ExiledToolkit"))
            .ToArray();

        Assert.NotEmpty(texts);
        var problems = TextsCheck.Problems(texts);
        Assert.True(problems.Count == 0, string.Join("\n", problems));
    }
}
