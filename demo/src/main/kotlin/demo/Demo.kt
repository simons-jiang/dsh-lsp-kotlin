package demo

fun main() {
    val greeter: Greeter = DefaultGreeter("Hello")
    val message = greeter.greet("world")
    val loud = greeter.welcome("simon")
    val mood = Mood.HAPPY
    val label = mood.label
    println(message + loud + label)
}
