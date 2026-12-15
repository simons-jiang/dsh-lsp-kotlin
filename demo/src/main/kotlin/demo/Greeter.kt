package demo

/** 打招呼的接口。 */
interface Greeter {
    /** 生成一句问候语。 */
    fun greet(name: String): String
}

/** 默认实现。 */
class DefaultGreeter(private val prefix: String) : Greeter {
    override fun greet(name: String): String = "$prefix, $name"

    fun shout(name: String): String = greet(name).uppercase()
}

/** 给接口加一句欢迎语。 */
fun Greeter.welcome(name: String): String = greet("welcome $name")

enum class Mood(val label: String) {
    HAPPY("happy"),
    CALM("calm");
}
