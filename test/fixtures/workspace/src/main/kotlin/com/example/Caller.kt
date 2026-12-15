package com.example

fun call(api: Api): String {
    val impl: Api = ApiImpl()
    val name = api.detail(1L)
    val other = impl.detail(2L)
    val kind: Kind = Kind.SPECIAL
    return other + name + kind.label
}

fun localScope(): String {
    val greeting = "hello"
    val message = greet(greeting)
    return message
}

fun greet(name: String): String = "hi $name"

fun concrete(): String {
    val impl = ApiImpl()
    return impl.detail(3L)
}
