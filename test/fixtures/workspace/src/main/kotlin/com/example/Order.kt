package com.example

/**
 * 订单。
 */
data class Order(val id: Long, var title: String) {
    val label: String = title

    fun summary(): String = title

    companion object {
        const val PREFIX = "order"

        fun empty(): Order = Order(0, "")
    }
}
