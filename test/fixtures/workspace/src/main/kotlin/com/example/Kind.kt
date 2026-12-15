package com.example

enum class Kind(val label: String) {
    SIMPLE("simple"),
    SPECIAL("special");

    fun matches(other: Kind): Boolean = this == other
}
